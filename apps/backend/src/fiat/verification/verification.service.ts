import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { DbService, type DbExecutor } from '../../db/db.service';
import { fiatVerifications } from '../../db/schema';
import {
  PajClient,
  PajRequestError,
  type PajKycSession,
} from '../../settlement/providers/paj/paj.client';
import { FiatError } from '../fiat.errors';
import { ServerAnalytics } from '../../analytics/server-analytics.service';

const PROVIDER = 'paj';

export type VerificationStatus =
  | 'unverified'
  | 'code_sent'
  | 'in_review'
  | 'verified'
  | 'declined';

export interface VerificationView {
  status: VerificationStatus;
  /** Present when declined; deliberately general, as the partner gives it. */
  declineCode?: string;
  codeExpiresAt?: string;
}

type Row = typeof fiatVerifications.$inferSelect;

/** The statuses that end a verification, as `server_kyc_completed` reports them. */
const DECISIONS: Record<string, VerificationStatus> = {
  VERIFIED: 'verified',
  DECLINED: 'declined',
};

/**
 * PAJ no longer serves consent text, so the wording the Consumer agrees to is
 * ours. Bump the version whenever the text changes.
 */
export const VERIFICATION_CONSENT = {
  version: 'prydd-2026-11-29',
  text: 'I agree that Paj may check my BVN with the Nigeria Inter-Bank Settlement System and send a code to the phone number on my BVN record, to confirm my identity for naira transfers.',
} as const;

const PUBLIC_STATUS: Record<string, VerificationStatus> = {
  OTP_SENT: 'code_sent',
  IN_REVIEW: 'in_review',
  VERIFIED: 'verified',
  DECLINED: 'declined',
};

/**
 * BVN verification through PAJ: the BVN is checked, a code goes to the phone
 * on the BVN record over WhatsApp, and the code coming back proves the person.
 * The BVN and code pass straight through and are never stored or logged.
 */
@Injectable()
export class FiatVerificationService {
  private readonly logger = new Logger(FiatVerificationService.name);

  constructor(
    private readonly db: DbService,
    private readonly paj: PajClient,
    private readonly config: ConfigService,
    @Optional() private readonly analytics?: ServerAnalytics,
  ) {}

  async view(userId: string): Promise<VerificationView> {
    let row = await this.row(userId);
    if (row?.status === 'IN_REVIEW') {
      row = await this.refresh(row).catch(() => row);
    }
    return toView(row);
  }

  consent(): { version: string; text: string } {
    return VERIFICATION_CONSENT;
  }

  async start(
    userId: string,
    bvn: string,
    consentVersion: string,
  ): Promise<VerificationView> {
    if (consentVersion !== VERIFICATION_CONSENT.version) {
      throw new FiatError(
        'CONSENT_OUTDATED',
        'The terms changed. Read them again and continue.',
        409,
      );
    }
    const existing = await this.row(userId);
    if (existing?.status === 'VERIFIED') return toView(existing);
    const externalUserId = existing?.externalUserId ?? this.pseudonym(userId);
    const session = await this.call(() =>
      this.paj.createKycSession({ externalUserId, bvn }),
    );
    return toView(await this.save(userId, externalUserId, session), session);
  }

  async confirm(userId: string, code: string): Promise<VerificationView> {
    const row = await this.row(userId);
    if (!row?.sessionId || row.status !== 'OTP_SENT') {
      throw new FiatError(
        'VERIFICATION_NOT_STARTED',
        'Enter your BVN first.',
        409,
      );
    }
    const sessionId = row.sessionId;
    let session: PajKycSession;
    try {
      session = await this.paj.verifyKycOtp(sessionId, code);
    } catch (error) {
      if (error instanceof PajRequestError && error.status === 400) {
        throw new FiatError(
          'WRONG_CODE',
          "That code didn't match. Check it and try again.",
        );
      }
      throw await this.sessionFailure(row, error);
    }
    return toView(
      await this.save(userId, row.externalUserId, session),
      session,
    );
  }

  async resend(userId: string): Promise<VerificationView> {
    const row = await this.row(userId);
    if (!row?.sessionId || row.status !== 'OTP_SENT') {
      throw new FiatError(
        'VERIFICATION_NOT_STARTED',
        'Enter your BVN first.',
        409,
      );
    }
    let session: PajKycSession;
    try {
      session = await this.paj.resendKycOtp(row.sessionId);
    } catch (error) {
      throw await this.sessionFailure(row, error);
    }
    return toView(
      await this.save(userId, row.externalUserId, session),
      session,
    );
  }

  /** The id PAJ knows the Consumer by, only while they are verified. */
  async verifiedExternalUserId(userId: string): Promise<string | null> {
    const row = await this.row(userId);
    return row?.status === 'VERIFIED' ? row.externalUserId : null;
  }

  /**
   * A decision PAJ reports later, usually the end of a manual review. The
   * callback is acted on only when it names a person we already started
   * verifying, and the status is read back from PAJ's API, never the body.
   */
  async applyHook(input: { externalUserId: string }): Promise<boolean> {
    const [row] = await this.db.client
      .select()
      .from(fiatVerifications)
      .where(
        and(
          eq(fiatVerifications.provider, PROVIDER),
          eq(fiatVerifications.externalUserId, input.externalUserId),
        ),
      );
    if (!row) return false;
    await this.refresh(row);
    return true;
  }

  private async refresh(row: Row): Promise<Row> {
    const customer = await this.paj.getKycCustomer(row.externalUserId);
    const updated = await this.decide(row.userId, (tx) =>
      tx
        .update(fiatVerifications)
        .set({
          status: customer.status,
          tier: customer.tier ?? null,
          declineCode: customer.declineCode ?? null,
          updatedAt: new Date(),
        })
        .where(eq(fiatVerifications.userId, row.userId))
        .returning(),
    );
    return updated ?? row;
  }

  /**
   * Runs a write and reports a decision it moved the Consumer into. With
   * analytics on, the row is locked first so a review that lands while the
   * app is also polling is reported by whichever got the lock, and only once.
   */
  private async decide(
    userId: string,
    write: (tx: DbExecutor) => Promise<Row[]>,
  ): Promise<Row | undefined> {
    if (!this.analytics?.enabled) {
      const [row] = await write(this.db.client);
      return row;
    }
    const { before, after } = await this.db.client.transaction(async (tx) => {
      const [prior] = await tx
        .select({ status: fiatVerifications.status })
        .from(fiatVerifications)
        .where(eq(fiatVerifications.userId, userId))
        .for('update');
      const [row] = await write(tx);
      return { before: prior?.status, after: row };
    });
    const decision = after && DECISIONS[after.status];
    if (decision && before !== after.status) {
      this.analytics?.capture(
        'server_kyc_completed',
        { consumerId: userId },
        { provider: PROVIDER, status: decision },
      );
    }
    return after;
  }

  private async row(userId: string): Promise<Row | null> {
    const [row] = await this.db.client
      .select()
      .from(fiatVerifications)
      .where(eq(fiatVerifications.userId, userId));
    return row ?? null;
  }

  private async save(
    userId: string,
    externalUserId: string,
    session: PajKycSession,
  ): Promise<Row> {
    const values = {
      provider: PROVIDER,
      externalUserId,
      status: session.status,
      sessionId: session.sessionId ?? null,
      tier: session.tier ?? null,
      declineCode: session.declineCode ?? null,
      updatedAt: new Date(),
    };
    const row = await this.decide(userId, (tx) =>
      tx
        .insert(fiatVerifications)
        .values({ userId, ...values })
        .onConflictDoUpdate({ target: fiatVerifications.userId, set: values })
        .returning(),
    );
    return row!;
  }

  /** Stable per user, so the partner sees one identity without our user id. */
  private pseudonym(userId: string): string {
    const key =
      this.config.get<string>('FIAT_PSEUDONYM_SECRET') ??
      this.config.get<string>('PAJ_API_KEY') ??
      '';
    return `prydd_${createHmac('sha256', key).update(userId).digest('hex').slice(0, 32)}`;
  }

  /**
   * PAJ answers 404 for a session it no longer knows, usually one that expired
   * or was replaced. Retrying can never work, so the session is dropped and
   * the Consumer starts again from their BVN.
   */
  private async sessionFailure(row: Row, error: unknown): Promise<FiatError> {
    if (!(error instanceof PajRequestError) || error.status !== 404) {
      return this.unavailable(error);
    }
    const ageSeconds = Math.round(
      (Date.now() - row.updatedAt.getTime()) / 1000,
    );
    this.logger.warn(`paj.kyc session_gone age_s=${ageSeconds}`);
    await this.db.client
      .update(fiatVerifications)
      .set({ status: 'NOT_STARTED', sessionId: null, updatedAt: new Date() })
      .where(
        // A late 404 for an old session must not clear one started since.
        and(
          eq(fiatVerifications.userId, row.userId),
          eq(fiatVerifications.sessionId, row.sessionId ?? ''),
          eq(fiatVerifications.status, 'OTP_SENT'),
        ),
      );
    return new FiatError(
      'CODE_EXPIRED',
      'That code has expired. Enter your BVN again to get a new one.',
      410,
    );
  }

  private async call<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw this.unavailable(error);
    }
  }

  private unavailable(error: unknown): FiatError {
    if (error instanceof FiatError) return error;
    if (error instanceof PajRequestError) {
      if (error.status === 429) {
        return new FiatError(
          'VERIFICATION_BUSY',
          'Too many attempts. Try again in a few minutes.',
          429,
        );
      }
      if (error.status === 400) {
        return new FiatError(
          'INVALID_BVN',
          'Check your BVN and try again.',
          422,
        );
      }
      // 403 here means PAJ has not switched KYC on for the business yet.
      this.logger.warn(`paj.kyc unavailable status=${error.status}`);
    }
    return new FiatError(
      'VERIFICATION_UNAVAILABLE',
      "Verification isn't available right now. Try again later.",
      503,
    );
  }
}

function toView(row: Row | null, session?: PajKycSession): VerificationView {
  if (!row) return { status: 'unverified' };
  const status = PUBLIC_STATUS[row.status] ?? 'unverified';
  return {
    status,
    ...(status === 'declined' && row.declineCode
      ? { declineCode: row.declineCode }
      : {}),
    ...(status === 'code_sent' && session?.expiresAt
      ? { codeExpiresAt: session.expiresAt }
      : {}),
  };
}

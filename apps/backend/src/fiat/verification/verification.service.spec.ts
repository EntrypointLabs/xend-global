import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DbService } from '../../db/db.service';
import {
  PajRequestError,
  type PajClient,
} from '../../settlement/providers/paj/paj.client';
import {
  FiatVerificationService,
  VERIFICATION_CONSENT,
} from './verification.service';

interface Row {
  userId: string;
  provider: string;
  externalUserId: string;
  customerId: string | null;
  sessionId: string | null;
  status: string;
  tier: number | null;
  declineCode: string | null;
  updatedAt: Date;
}

/** One-table stand-in for the drizzle calls the service makes. */
function fakeDb(rows: Row[]) {
  const thenable = <T>(value: () => T) => ({
    then: (resolve: (v: T) => unknown) =>
      Promise.resolve(value()).then(resolve),
  });
  const client = {
    select: () => ({
      from: () => ({ where: () => thenable(() => rows.slice(0, 1)) }),
    }),
    insert: () => ({
      values: (v: Row) => ({
        onConflictDoUpdate: ({ set }: { set: Partial<Row> }) => ({
          returning: () => {
            const existing = rows.find((r) => r.userId === v.userId);
            if (existing) Object.assign(existing, set);
            else rows.push({ ...v });
            return Promise.resolve([existing ?? rows[rows.length - 1]]);
          },
        }),
      }),
    }),
    update: () => ({
      set: (set: Partial<Row>) => ({
        where: () => {
          Object.assign(rows[0], set);
          return {
            then: (resolve: (v: undefined) => unknown) =>
              Promise.resolve(undefined).then(resolve),
            returning: () => Promise.resolve([rows[0]]),
          };
        },
      }),
    }),
  };
  return { client } as unknown as DbService;
}

function make(rows: Row[] = []) {
  const paj = {
    createKycSession: jest.fn().mockResolvedValue({
      sessionId: 'kys_1',
      status: 'OTP_SENT',
      externalUserId: 'prydd_x',
      expiresAt: '2026-11-29T12:10:00Z',
    }),
    verifyKycOtp: jest.fn(),
    resendKycOtp: jest.fn(),
    getKycCustomer: jest.fn().mockResolvedValue({
      externalUserId: 'prydd_x',
      status: 'VERIFIED',
      tier: 1,
    }),
  };
  const config = {
    get: (k: string) => (k === 'FIAT_PSEUDONYM_SECRET' ? 'secret' : undefined),
  } as unknown as ConfigService;
  const service = new FiatVerificationService(
    fakeDb(rows),
    paj as unknown as PajClient,
    config,
  );
  return { service, paj, rows };
}

const verified = (status = 'VERIFIED'): Row => ({
  userId: 'ada',
  provider: 'paj',
  externalUserId: 'prydd_x',
  customerId: null,
  sessionId: null,
  status,
  tier: 1,
  declineCode: null,
  updatedAt: new Date(),
});

const codeSent = (): Row => ({
  ...verified('OTP_SENT'),
  sessionId: 'kys_old',
  tier: null,
});

describe('FiatVerificationService', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  it('serves its own consent text without calling PAJ', () => {
    const { service } = make();
    expect(service.consent()).toEqual(VERIFICATION_CONSENT);
  });

  it('refuses a start made against consent text that has since changed', async () => {
    const { service, paj } = make();
    await expect(
      service.start('ada', '22222222222', 'v0'),
    ).rejects.toMatchObject({
      response: { code: 'CONSENT_OUTDATED' },
    });
    expect(paj.createKycSession).not.toHaveBeenCalled();
  });

  it('sends PAJ only the pseudonym and BVN, then reports the code as sent', async () => {
    const { service, paj } = make();
    const view = await service.start(
      'ada',
      '22222222222',
      VERIFICATION_CONSENT.version,
    );
    const [[sent]] = paj.createKycSession.mock.calls as [
      [Record<string, string>],
    ];
    expect(Object.keys(sent).sort()).toEqual(['bvn', 'externalUserId']);
    expect(sent.externalUserId).toMatch(/^prydd_[0-9a-f]{32}$/);
    expect(view).toEqual({
      status: 'code_sent',
      codeExpiresAt: '2026-11-29T12:10:00Z',
    });
  });

  it('treats a verified Consumer as verified without any PAJ customer id', async () => {
    const { service } = make([verified()]);
    expect(await service.verifiedExternalUserId('ada')).toBe('prydd_x');
  });

  it('names nobody to PAJ before verification finishes', async () => {
    const { service } = make([verified('IN_REVIEW')]);
    expect(await service.verifiedExternalUserId('ada')).toBeNull();
  });

  it('reads a review decision back from PAJ by the pseudonym', async () => {
    const { service, paj, rows } = make([verified('IN_REVIEW')]);
    const view = await service.view('ada');
    expect(paj.getKycCustomer).toHaveBeenCalledWith('prydd_x');
    expect(view.status).toBe('verified');
    expect(rows[0].status).toBe('VERIFIED');
  });

  it.each([
    ['entering a code', 'verifyKycOtp', 'confirm'],
    ['asking for a new code', 'resendKycOtp', 'resend'],
  ] as const)(
    'drops a session PAJ no longer knows when %s, so the Consumer starts again',
    async (_when, pajCall, action) => {
      const { service, paj, rows } = make([codeSent()]);
      paj[pajCall].mockRejectedValue(new PajRequestError(404, 'not found'));
      const attempt =
        action === 'confirm'
          ? service.confirm('ada', '1234')
          : service.resend('ada');
      await expect(attempt).rejects.toMatchObject({
        response: { code: 'CODE_EXPIRED' },
        status: 410,
      });
      expect(rows[0]).toMatchObject({ status: 'NOT_STARTED', sessionId: null });
      expect(await service.view('ada')).toEqual({ status: 'unverified' });
    },
  );

  it('keeps the session when PAJ is only failing for now', async () => {
    const { service, paj, rows } = make([codeSent()]);
    paj.verifyKycOtp.mockRejectedValue(new PajRequestError(502, 'bad gateway'));
    await expect(service.confirm('ada', '1234')).rejects.toMatchObject({
      response: { code: 'VERIFICATION_UNAVAILABLE' },
    });
    expect(rows[0]).toMatchObject({ status: 'OTP_SENT', sessionId: 'kys_old' });
  });

  it('applies a KYC callback only for someone we started verifying', async () => {
    const known = make([verified('IN_REVIEW')]);
    expect(await known.service.applyHook({ externalUserId: 'prydd_x' })).toBe(
      true,
    );
    const unknown = make([]);
    expect(await unknown.service.applyHook({ externalUserId: 'prydd_y' })).toBe(
      false,
    );
    expect(unknown.paj.getKycCustomer).not.toHaveBeenCalled();
  });
});

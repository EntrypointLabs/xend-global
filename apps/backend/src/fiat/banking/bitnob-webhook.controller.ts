import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { BankingRegistry } from './banking.registry';
import { BitnobDepositsService } from './bitnob-deposits.service';
import {
  parseBitnobEvent,
  verifyBitnobWebhook,
  type BitnobEvent,
} from './bitnob.adapter';
import {
  BankNotificationInbox,
  type BankNotificationIdentity,
} from './notification-inbox';

type RawRequest = Request & { rawBody?: Buffer };

export interface BitnobNotification extends BankNotificationIdentity {
  eventType: 'deposit' | 'conversion' | 'withdrawal';
  reference: string;
  virtualAccountId: string | null;
  /** What the signed delivery claimed; the deposit is read back before use. */
  amountMinor: string | null;
  outcome: 'succeeded' | 'failed' | null;
  signature: string | null;
}

/**
 * Files Bitnob deliveries for reconciliation. Filing one credits nobody: each
 * is a reason to read the deposit, order or transfer back, and a filed
 * deposit starts that read without holding up the answer.
 *
 * Bitnob retries a 401 or 5xx and drops a 400 for good, so a refused
 * signature stays retryable through a secret rotation.
 */
@Controller('webhooks/bitnob')
export class BitnobWebhookController {
  constructor(
    private readonly config: ConfigService,
    private readonly banking: BankingRegistry,
    private readonly inbox: BankNotificationInbox,
    private readonly deposits: BitnobDepositsService,
  ) {}

  @Post()
  @HttpCode(200)
  async receive(
    @Req() req: RawRequest,
    @Headers('x-bitnob-signature') signature: string | undefined,
  ) {
    const secret = this.config.get<string>('BITNOB_SANDBOX_WEBHOOK_SECRET');
    const clientId = this.config.get<string>('BITNOB_SANDBOX_CLIENT_ID');
    if (
      this.config.get<string>('NODE_ENV') === 'production' ||
      !secret ||
      !clientId ||
      !this.banking.accountProvisioningReady('bitnob')
    )
      throw new ServiceUnavailableException(
        'Bitnob sandbox webhook is not configured.',
      );
    if (!req.rawBody || !verifyBitnobWebhook(req.rawBody, signature, secret))
      throw new UnauthorizedException('Invalid Bitnob webhook signature.');
    let event: BitnobEvent;
    try {
      event = parseBitnobEvent(req.rawBody);
    } catch {
      throw new BadRequestException('Unreadable Bitnob event.');
    }
    if (event.kind === 'ignored')
      return { accepted: true as const, ignored: true };
    const notification: BitnobNotification = {
      eventType: event.kind,
      requestId: event.eventId,
      merchantId: clientId,
      transactionId:
        event.kind === 'deposit' ? event.transactionId : event.reference,
      reference: event.reference,
      virtualAccountId:
        event.kind === 'deposit' ? event.virtualAccountId : null,
      amountMinor: event.kind === 'deposit' ? event.amountMinor : null,
      outcome: event.kind === 'deposit' ? null : event.status,
      signature: event.kind === 'withdrawal' ? event.signature : null,
    };
    const filed = await this.inbox.receive('bitnob', 'sandbox', notification);
    if (event.kind === 'deposit') void this.deposits.drain();
    return filed;
  }
}

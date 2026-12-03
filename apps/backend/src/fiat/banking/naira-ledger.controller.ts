import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { ConsumerAuthGuard } from '../../auth/consumer-auth.guard';
import { UnifiedLocalGuard } from '../unified/unified-local.guard';
import { BitnobDepositsService } from './bitnob-deposits.service';

@Controller('fiat/banking/ledger')
@UseGuards(ConsumerAuthGuard)
export class NairaLedgerController {
  constructor(private readonly deposits: BitnobDepositsService) {}
  @Get()
  get(@Req() req: { user: { userId: string } }) {
    return this.deposits.nairaStatement(req.user.userId);
  }
}

/** Loopback-only developer identity; the same owned-account read. */
@Controller('dev/fiat/banking/ledger')
@UseGuards(UnifiedLocalGuard)
export class NairaLedgerLocalController {
  constructor(private readonly deposits: BitnobDepositsService) {}
  @Get()
  get(@Req() req: { user: { userId: string } }) {
    return this.deposits.nairaStatement(req.user.userId);
  }
}

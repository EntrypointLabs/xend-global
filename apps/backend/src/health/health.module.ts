import { Module } from '@nestjs/common';
import { PaycrestClient } from '../fiat/providers/paycrest/paycrest.client';
import { RedisModule } from '../redis/redis.module';
import { SettlementAuthorityModule } from '../settlement/settlement-authority.module';
import { PajModule } from '../settlement/providers/paj/paj.module';
import { SolanaModule } from '../solana/solana.module';
import { HealthController } from './health.controller';
import { PlatformHealthController } from './platform-health.controller';
import { PlatformHealthService } from './platform-health.service';

/** DbService comes from the global DbModule. */
@Module({
  imports: [RedisModule, SolanaModule, SettlementAuthorityModule, PajModule],
  controllers: [HealthController, PlatformHealthController],
  providers: [PlatformHealthService, PaycrestClient],
})
export class HealthModule {}

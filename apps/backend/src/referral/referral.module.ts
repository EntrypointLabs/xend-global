import { Module } from '@nestjs/common';
import { ReferralController } from './referral.controller';
import { ReferralService } from './referral.service';
import { DrizzleReferralStore, REFERRAL_STORE } from './referral.store';

@Module({
  controllers: [ReferralController],
  providers: [
    { provide: REFERRAL_STORE, useClass: DrizzleReferralStore },
    {
      provide: ReferralService,
      useFactory: (store: DrizzleReferralStore) => new ReferralService(store),
      inject: [REFERRAL_STORE],
    },
  ],
})
export class ReferralModule {}

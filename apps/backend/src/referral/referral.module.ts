import { Module } from '@nestjs/common';
import { NamesModule } from '../names/names.module';
import { NAMES_STORE, type NamesStore } from '../names/names.store';
import { ReferralController } from './referral.controller';
import { ReferralService } from './referral.service';
import { DrizzleReferralStore, REFERRAL_STORE } from './referral.store';

@Module({
  imports: [NamesModule],
  controllers: [ReferralController],
  providers: [
    { provide: REFERRAL_STORE, useClass: DrizzleReferralStore },
    {
      provide: ReferralService,
      useFactory: (store: DrizzleReferralStore, names: NamesStore) =>
        new ReferralService(store, undefined, (ids) =>
          names.activeNamesFor(ids),
        ),
      inject: [REFERRAL_STORE, NAMES_STORE],
    },
  ],
})
export class ReferralModule {}

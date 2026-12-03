import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NAMES_CHAIN, Web3NamesChain, type NamesChain } from './names-chain';
import { NamesController } from './names.controller';
import { NamesService } from './names.service';
import { DrizzleNamesStore, NAMES_STORE, type NamesStore } from './names.store';

@Module({
  controllers: [NamesController],
  providers: [
    { provide: NAMES_STORE, useClass: DrizzleNamesStore },
    { provide: NAMES_CHAIN, useClass: Web3NamesChain },
    {
      provide: NamesService,
      useFactory: (
        store: NamesStore,
        chain: NamesChain,
        config: ConfigService,
      ) =>
        new NamesService(
          store,
          chain,
          config.get<string>('PRYDD_NAMES_WEB_HOST') ?? 'prydd.co',
          config.get<boolean>('PRYDD_NAMES_ONCHAIN') === true,
        ),
      inject: [NAMES_STORE, NAMES_CHAIN, ConfigService],
    },
  ],
  exports: [NAMES_STORE, NamesService],
})
export class NamesModule {}

import { Module } from '@nestjs/common';
import { WalletsService } from './wallets.service';
import { WalletsController } from './wallets.controller';
import { SolanaModule } from '../solana/solana.module';
import { PricesModule } from '../prices/prices.module';
import { TokensModule } from '../tokens/tokens.module';
import { NamesModule } from '../names/names.module';

@Module({
  // SolanaModule provides SOLANA_RPC for the /wallet/me/* endpoints;
  // PricesModule provides TOKEN_PRICE_PROVIDER for their USD values.
  // NamesModule: closing an Account releases its Prydd Name first.
  imports: [SolanaModule, PricesModule, TokensModule, NamesModule],
  controllers: [WalletsController],
  providers: [WalletsService],
})
export class WalletsModule {}

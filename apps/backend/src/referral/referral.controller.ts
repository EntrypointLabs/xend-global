import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { ConsumerAuthGuard } from '../auth/consumer-auth.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
  ClaimReferralSchema,
  LeaderboardQuerySchema,
  type ClaimReferral,
  type ClaimReferralResponse,
  type Leaderboard,
  type LeaderboardQuery,
  type MyReferrals,
} from './dtos';
import {
  ReferralAlreadyClaimedError,
  ReferralCodeNotFoundError,
  ReferralSelfError,
  ReferralWindowClosedError,
} from './referral.errors';
import { ReferralService } from './referral.service';

interface AuthenticatedRequest extends Request {
  user: { userId: string; walletAddress: string };
}

/**
 * Error mapping:
 *   ReferralCodeNotFoundError    -> 404 REFERRAL_CODE_NOT_FOUND
 *   ReferralSelfError            -> 422 REFERRAL_SELF
 *   ReferralAlreadyClaimedError  -> 409 REFERRAL_ALREADY_CLAIMED
 *   ReferralWindowClosedError    -> 409 REFERRAL_WINDOW_CLOSED
 */
@Controller('referrals')
export class ReferralController {
  constructor(private readonly referrals: ReferralService) {}

  @Get('me')
  @UseGuards(ConsumerAuthGuard)
  mine(@Req() req: AuthenticatedRequest): Promise<MyReferrals> {
    return this.referrals.mine(req.user.userId);
  }

  @Post('claim')
  @HttpCode(200)
  @UseGuards(ConsumerAuthGuard)
  async claim(
    @Req() req: AuthenticatedRequest,
    @Body(new ZodValidationPipe(ClaimReferralSchema)) dto: ClaimReferral,
  ): Promise<ClaimReferralResponse> {
    try {
      return await this.referrals.claim(req.user.userId, dto.code);
    } catch (err) {
      throw toHttp(err);
    }
  }

  /**
   * Unauthenticated: the website renders it. It names nobody, only the codes
   * people already share in public, and how many each brought.
   */
  @Get('leaderboard')
  @Header('Cache-Control', 'public, max-age=60')
  leaderboard(
    @Query(new ZodValidationPipe(LeaderboardQuerySchema))
    query: LeaderboardQuery,
  ): Promise<Leaderboard> {
    return this.referrals.leaderboard(query.limit);
  }
}

function toHttp(err: unknown): unknown {
  const status =
    err instanceof ReferralCodeNotFoundError
      ? HttpStatus.NOT_FOUND
      : err instanceof ReferralSelfError
        ? HttpStatus.UNPROCESSABLE_ENTITY
        : err instanceof ReferralAlreadyClaimedError ||
            err instanceof ReferralWindowClosedError
          ? HttpStatus.CONFLICT
          : null;
  if (status === null) return err;
  const { code, message } = err as Error & { code: string };
  return new HttpException({ code, message }, status);
}

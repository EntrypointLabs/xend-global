import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpException,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { ConsumerAuthGuard } from '../auth/consumer-auth.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
  AvailabilityQuerySchema,
  ClaimNameSchema,
  type AvailabilityQuery,
  type ClaimName,
} from './dtos';
import {
  NameAlreadyHeldError,
  NameChainError,
  NameInvalidError,
  NameNeedsAccountError,
  NameNotHeldError,
  NameTakenError,
  NamesUnavailableError,
} from './names.errors';
import {
  NamesService,
  type Availability,
  type PryddName,
} from './names.service';

interface AuthenticatedRequest extends Request {
  user: { userId: string; walletAddress: string };
}

/**
 * Error mapping:
 *   NameInvalidError       -> 422 NAME_INVALID (with `reason`)
 *   NameTakenError         -> 409 NAME_TAKEN
 *   NameAlreadyHeldError   -> 409 NAME_ALREADY_HELD
 *   NameNeedsAccountError  -> 409 NAME_NEEDS_ACCOUNT
 *   NameNotHeldError       -> 404 NAME_NOT_HELD
 *   NamesUnavailableError  -> 503 NAMES_UNAVAILABLE
 *   NameChainError         -> 502 NAME_CHAIN_FAILED
 */
@Controller('names')
export class NamesController {
  constructor(private readonly names: NamesService) {}

  @Get('me')
  @UseGuards(ConsumerAuthGuard)
  async mine(
    @Req() req: AuthenticatedRequest,
  ): Promise<{ name: PryddName | null; claimsOpen: boolean }> {
    return {
      name: await this.names.mine(req.user.userId),
      claimsOpen: this.names.claimsOpen,
    };
  }

  @Get('availability')
  @UseGuards(ConsumerAuthGuard)
  availability(
    @Req() req: AuthenticatedRequest,
    @Query(new ZodValidationPipe(AvailabilityQuerySchema))
    query: AvailabilityQuery,
  ): Promise<Availability> {
    return this.names.availability(req.user.userId, query.name);
  }

  @Post()
  @UseGuards(ConsumerAuthGuard)
  async claim(
    @Req() req: AuthenticatedRequest,
    @Body(new ZodValidationPipe(ClaimNameSchema)) dto: ClaimName,
  ): Promise<PryddName> {
    try {
      return await this.names.claim(req.user.userId, dto.name);
    } catch (err) {
      throw toHttp(err);
    }
  }

  @Delete('me')
  @HttpCode(204)
  @UseGuards(ConsumerAuthGuard)
  async release(@Req() req: AuthenticatedRequest): Promise<void> {
    try {
      await this.names.release(req.user.userId);
    } catch (err) {
      throw toHttp(err);
    }
  }

  /**
   * Unauthenticated: the website's `<name>.prydd.co` card and anyone else may
   * ask. Read from the chain, so it says exactly what a wallet would resolve.
   */
  @Get(':name')
  @Header('Cache-Control', 'public, max-age=60')
  async lookup(@Param('name') name: string): Promise<PryddName> {
    const found = await this.names.lookup(name);
    if (!found) {
      throw new NotFoundException({
        code: 'NAME_NOT_FOUND',
        message: 'Nobody has that name.',
      });
    }
    return found;
  }
}

function toHttp(err: unknown): unknown {
  if (err instanceof NameInvalidError) {
    return new HttpException(
      { code: err.code, message: err.message, reason: err.reason },
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
  const status =
    err instanceof NameTakenError ||
    err instanceof NameAlreadyHeldError ||
    err instanceof NameNeedsAccountError
      ? HttpStatus.CONFLICT
      : err instanceof NameNotHeldError
        ? HttpStatus.NOT_FOUND
        : err instanceof NamesUnavailableError
          ? HttpStatus.SERVICE_UNAVAILABLE
          : err instanceof NameChainError
            ? HttpStatus.BAD_GATEWAY
            : null;
  if (status === null) return err;
  const { code, message } = err as Error & { code: string };
  return new HttpException({ code, message }, status);
}

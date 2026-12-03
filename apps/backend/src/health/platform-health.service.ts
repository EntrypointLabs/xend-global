import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { DbService } from '../db/db.service';
import { PaycrestClient } from '../fiat/providers/paycrest/paycrest.client';
import { REDIS_CLIENT } from '../redis/redis.constants';
import {
  SETTLEMENT_AUTHORITY_SIGNER,
  type SettlementAuthoritySigner,
} from '../settlement/settlement-authority.interface';
import { PajClient } from '../settlement/providers/paj/paj.client';
import { SOLANA_RPC, type SolanaRpc } from '../solana/solana-rpc.interface';

export const PLATFORM_COMPONENTS = [
  'api',
  'solana-rpc',
  'fee-payer',
  'paj',
  'paycrest',
  'deposits',
  'withdrawals',
] as const;
export type PlatformComponent = (typeof PLATFORM_COMPONENTS)[number];

/** `off` is a provider this deployment does not use, so it never alerts. */
export type ComponentStatus = 'up' | 'degraded' | 'down' | 'off';

export interface ComponentReport {
  status: ComponentStatus;
  reason?: string;
}

export interface PlatformReport {
  checkedAt: string;
  components: Record<PlatformComponent, ComponentReport>;
}

const CHECK_TIMEOUT_MS = 5000;
// Every monitor polls its own component, so one run serves them all and a
// burst of polls never turns into a burst of partner API calls.
const CACHE_MS = 60_000;
const LAMPORTS_PER_SOL = 1_000_000_000;
const DEFAULT_MIN_SOL = 0.05;
const STUCK_AFTER_MINUTES = 30;
const PAYCREST_PROBE_USDC = '10';

interface StuckRow extends Record<string, unknown> {
  direction: string | null;
  n: number;
}

function withTimeout<T>(work: Promise<T>, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${CHECK_TIMEOUT_MS}ms`)),
      CHECK_TIMEOUT_MS,
    );
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The state of everything a Consumer's money depends on, for an outside
 * uptime monitor. Reasons are short and generic: the endpoint is open, so it
 * names what is wrong without amounts, balances or order ids.
 */
@Injectable()
export class PlatformHealthService {
  private readonly logger = new Logger(PlatformHealthService.name);
  private cached?: { at: number; report: Promise<PlatformReport> };

  constructor(
    private readonly config: ConfigService,
    private readonly db: DbService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(SOLANA_RPC) private readonly solana: SolanaRpc,
    @Inject(SETTLEMENT_AUTHORITY_SIGNER)
    private readonly authority: SettlementAuthoritySigner,
    private readonly paj: PajClient,
    private readonly paycrest: PaycrestClient,
  ) {}

  report(now = Date.now()): Promise<PlatformReport> {
    if (!this.cached || now - this.cached.at >= CACHE_MS) {
      const report = this.run(now);
      this.cached = { at: now, report };
      report.catch(() => {
        this.cached = undefined;
      });
    }
    return this.cached.report;
  }

  private async run(now: number): Promise<PlatformReport> {
    const [api, rpc, paj, paycrest, stuck] = await Promise.all([
      this.api(),
      this.rpc(),
      this.pajCheck(),
      this.paycrestCheck(),
      this.stuckOrders(),
    ]);
    return {
      checkedAt: new Date(now).toISOString(),
      components: {
        api,
        'solana-rpc': rpc.report,
        'fee-payer': this.feePayer(rpc.lamports),
        paj,
        paycrest,
        deposits: stuck.receive,
        withdrawals: stuck.send,
      },
    };
  }

  private async api(): Promise<ComponentReport> {
    const failed: string[] = [];
    await Promise.all([
      this.attempt('db', () => this.db.ping(CHECK_TIMEOUT_MS)).then(
        (ok) => ok || failed.push('database'),
      ),
      this.attempt('redis', () =>
        withTimeout(this.redis.ping(), 'redis ping'),
      ).then((ok) => ok || failed.push('redis')),
    ]);
    return failed.length === 0
      ? { status: 'up' }
      : { status: 'down', reason: `${failed.join(' and ')} not answering` };
  }

  private async rpc(): Promise<{
    report: ComponentReport;
    lamports?: bigint;
  }> {
    try {
      const lamports = await withTimeout(
        this.solana.getSolBalance(this.authority.address),
        'solana balance',
      );
      return { report: { status: 'up' }, lamports };
    } catch (err) {
      this.logger.warn(
        `platform.solana-rpc.fail message=${(err as Error).message}`,
      );
      return {
        report: { status: 'down', reason: 'Solana RPC not answering' },
      };
    }
  }

  private feePayer(lamports: bigint | undefined): ComponentReport {
    if (lamports === undefined) {
      return { status: 'down', reason: 'balance unreadable' };
    }
    const sol = Number(
      this.config.get<string>('FEE_PAYER_MIN_SOL') ?? DEFAULT_MIN_SOL,
    );
    const min = BigInt(
      Math.round(
        (Number.isFinite(sol) && sol > 0 ? sol : DEFAULT_MIN_SOL) *
          LAMPORTS_PER_SOL,
      ),
    );
    return lamports >= min
      ? { status: 'up' }
      : {
          status: 'degraded',
          reason: 'fee payer below its SOL floor; bank sends will be refused',
        };
  }

  private async pajCheck(): Promise<ComponentReport> {
    if (!this.config.get<string>('PAJ_API_KEY')) return { status: 'off' };
    const ok = await this.attempt('paj', () =>
      this.paj.getRates(CHECK_TIMEOUT_MS),
    );
    return ok
      ? { status: 'up' }
      : { status: 'down', reason: 'PAJ rates request failed' };
  }

  private async paycrestCheck(): Promise<ComponentReport> {
    if (!this.paycrest.configured()) return { status: 'off' };
    try {
      const rate = await withTimeout(
        this.paycrest.sellRate(PAYCREST_PROBE_USDC),
        'paycrest rate',
      );
      return rate
        ? { status: 'up' }
        : {
            status: 'degraded',
            reason: 'Paycrest has no liquidity provider for NGN',
          };
    } catch (err) {
      this.logger.warn(
        `platform.paycrest.fail message=${(err as Error).message}`,
      );
      return { status: 'down', reason: 'Paycrest rates request failed' };
    }
  }

  /**
   * An order the provider took but never finished. A deposit stuck here is
   * naira that left a bank account with no USDC to show for it, which is
   * what an outage looks like to a Consumer even when every API answers.
   */
  private async stuckOrders(): Promise<{
    receive: ComponentReport;
    send: ComponentReport;
  }> {
    let rows: StuckRow[];
    try {
      const result = await withTimeout(
        this.db.client.execute<StuckRow>(sql`
          select payload->'route'->>'direction' as direction, count(*)::int as n
          from fiat_orders
          where payload->>'status' in ('creating', 'processing', 'needs_attention', 'return_pending')
            and coalesce((payload->>'simulation')::boolean, false) = false
            and (payload->>'updatedAt')::timestamptz
              < now() - make_interval(mins => ${STUCK_AFTER_MINUTES})
          group by 1
        `),
        'stuck orders',
      );
      rows = result.rows;
    } catch (err) {
      this.logger.warn(
        `platform.orders.fail message=${(err as Error).message}`,
      );
      const unknown: ComponentReport = {
        status: 'down',
        reason: 'order table unreadable',
      };
      return { receive: unknown, send: unknown };
    }
    const count = (direction: string) =>
      rows.find((r) => r.direction === direction)?.n ?? 0;
    const describe = (n: number): ComponentReport =>
      n === 0
        ? { status: 'up' }
        : {
            status: 'degraded',
            reason: `${n} order${n === 1 ? '' : 's'} unfinished after ${STUCK_AFTER_MINUTES} minutes`,
          };
    return {
      receive: describe(count('receive')),
      send: describe(count('send')),
    };
  }

  private async attempt(
    name: string,
    run: () => Promise<unknown>,
  ): Promise<boolean> {
    try {
      await run();
      return true;
    } catch (err) {
      this.logger.warn(
        `platform.${name}.fail message=${(err as Error).message}`,
      );
      return false;
    }
  }
}

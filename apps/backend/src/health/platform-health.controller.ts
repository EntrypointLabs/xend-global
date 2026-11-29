import {
  Controller,
  Get,
  HttpStatus,
  NotFoundException,
  Param,
  Res,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import {
  PLATFORM_COMPONENTS,
  PlatformHealthService,
  type ComponentReport,
  type PlatformComponent,
  type PlatformReport,
} from './platform-health.service';

const HEALTHY: ReadonlySet<ComponentReport['status']> = new Set(['up', 'off']);

/**
 * One URL per component so each uptime monitor, and each row on the status
 * page, tracks one thing: 200 while it works, 503 the moment it does not.
 */
@Controller('health/platform')
@SkipThrottle()
export class PlatformHealthController {
  constructor(private readonly health: PlatformHealthService) {}

  @Get()
  async all(
    @Res({ passthrough: true }) res: Response,
  ): Promise<PlatformReport> {
    const report = await this.health.report();
    const healthy = Object.values(report.components).every((c) =>
      HEALTHY.has(c.status),
    );
    res.status(healthy ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return report;
  }

  @Get(':component')
  async one(
    @Param('component') component: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ComponentReport & { component: string; checkedAt: string }> {
    if (!PLATFORM_COMPONENTS.includes(component as PlatformComponent)) {
      throw new NotFoundException('Unknown component.');
    }
    const report = await this.health.report();
    const result = report.components[component as PlatformComponent];
    res.status(
      HEALTHY.has(result.status)
        ? HttpStatus.OK
        : HttpStatus.SERVICE_UNAVAILABLE,
    );
    return { component, checkedAt: report.checkedAt, ...result };
  }
}

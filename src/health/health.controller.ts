import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { Public } from '../common/decorators/public.decorator';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Liveness and readiness probe.
 *
 * Public on purpose: a deployment platform has to be able to ask whether the
 * process is up before it has any credentials. It exposes nothing but three words
 * and a timestamp — no version numbers, no configuration, no database details.
 */
@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @Public()
  @ResponseMessage('Service is healthy')
  @ApiOperation({ summary: 'Check that the API and its database connection are alive' })
  async check(): Promise<{ status: string; database: string; checkedAt: string }> {
    const databaseIsReachable = await this.prisma.isHealthy();

    return {
      status: databaseIsReachable ? 'ok' : 'degraded',
      database: databaseIsReachable ? 'connected' : 'unreachable',
      checkedAt: new Date().toISOString(),
    };
  }
}

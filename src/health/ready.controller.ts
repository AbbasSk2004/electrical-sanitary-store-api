import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { Public } from '../common/decorators/public.decorator';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { PrismaService } from '../prisma/prisma.service';

/** Deployment readiness is separate from the existing /health response contract. */
@ApiTags('Health')
@Controller('ready')
export class ReadyController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @Public()
  @ResponseMessage('Service is ready')
  @ApiOperation({ summary: 'Check database readiness with a three-second deadline' })
  async check(): Promise<{ status: string; database: string; checkedAt: string }> {
    if (!(await this.prisma.isReady())) {
      throw new ServiceUnavailableException('Service is not ready');
    }

    return {
      status: 'ok',
      database: 'connected',
      checkedAt: new Date().toISOString(),
    };
  }
}

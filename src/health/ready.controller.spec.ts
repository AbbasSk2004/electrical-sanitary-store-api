import { ServiceUnavailableException } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { HealthController } from './health.controller';
import { ReadyController } from './ready.controller';

describe('Readiness response', () => {
  const prisma = { isReady: jest.fn(), isHealthy: jest.fn() };
  const ready = new ReadyController(prisma as unknown as PrismaService);

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('returns connected readiness only after a successful database query', async () => {
    prisma.isReady.mockResolvedValue(true);

    await expect(ready.check()).resolves.toEqual({
      status: 'ok',
      database: 'connected',
      checkedAt: expect.any(String),
    });
  });

  it('returns an HTTP 503 exception when the database is unavailable or timed out', async () => {
    prisma.isReady.mockResolvedValue(false);

    try {
      await ready.check();
      throw new Error('Expected readiness to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect((error as ServiceUnavailableException).getStatus()).toBe(503);
      expect((error as ServiceUnavailableException).message).toBe('Service is not ready');
    }
  });

  it('preserves the existing degraded /health response', async () => {
    prisma.isHealthy.mockResolvedValue(false);
    const health = new HealthController(prisma as unknown as PrismaService);

    await expect(health.check()).resolves.toEqual({
      status: 'degraded',
      database: 'unreachable',
      checkedAt: expect.any(String),
    });
  });
});

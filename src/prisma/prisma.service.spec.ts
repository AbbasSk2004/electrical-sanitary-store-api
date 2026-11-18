import { ConfigService } from '@nestjs/config';

import { PrismaService } from './prisma.service';

describe('Prisma readiness', () => {
  let prisma: PrismaService;
  let transaction: jest.SpyInstance;

  beforeEach(() => {
    prisma = new PrismaService(
      new ConfigService({
        databaseUrl: 'postgresql://postgres:postgres@127.0.0.1:5432/store_test',
        databasePool: { connectionLimit: 5, minimumIdle: 0, connectTimeoutMs: 10_000 },
      }),
    );
    transaction = jest.spyOn(prisma, '$transaction');
  });

  afterEach(async () => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    await prisma.$disconnect();
  });

  it('runs SELECT 1 with bounded transaction acquisition and execution', async () => {
    const queryRaw = jest.fn().mockResolvedValue([{ '?column?': 1 }]);
    transaction.mockImplementation((operation) => operation({ $queryRaw: queryRaw }));

    await expect(prisma.isReady()).resolves.toBe(true);
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(queryRaw.mock.calls[0][0].join('')).toBe('SELECT 1');
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      maxWait: 1_000,
      timeout: 2_000,
    });
  });

  it('reports database failures without passing error details to the caller', async () => {
    transaction.mockRejectedValue(new Error('private connection detail'));

    await expect(prisma.isReady()).resolves.toBe(false);
  });

  it('shares concurrent probes and returns within three seconds if the driver stalls', async () => {
    jest.useFakeTimers();
    let finish!: (ready: boolean) => void;
    transaction.mockReturnValue(
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
    );

    const first = prisma.isReady();
    const second = prisma.isReady();
    expect(transaction).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(3_000);
    await expect(first).resolves.toBe(false);
    await expect(second).resolves.toBe(false);

    const third = prisma.isReady();
    expect(transaction).toHaveBeenCalledTimes(1);
    finish(true);
    await expect(third).resolves.toBe(true);
    expect(jest.getTimerCount()).toBe(0);

    transaction.mockResolvedValue(true);
    await expect(prisma.isReady()).resolves.toBe(true);
    expect(transaction).toHaveBeenCalledTimes(2);
  });
});

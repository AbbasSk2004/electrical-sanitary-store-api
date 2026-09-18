import { Global, Module } from '@nestjs/common';

import { PrismaService } from './prisma.service';

/**
 * Global so that feature modules can inject `PrismaService` without each of them
 * re-importing this module.  The database connection is genuinely application
 * wide, so making it global removes boilerplate rather than hiding a dependency.
 */
@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}

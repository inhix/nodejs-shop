import { Global, Module } from '@nestjs/common';

import { AuditService } from './audit/audit.service.js';

/**
 * Shared infrastructure every module may use (docs/architecture.md, "Table ownership"): the
 * audit log now, the transactional outbox in Phase 3. Its tables are written only through
 * these services.
 */
@Global()
@Module({
  providers: [AuditService],
  exports: [AuditService],
})
export class PlatformModule {}

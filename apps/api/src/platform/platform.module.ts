import { Global, Module } from '@nestjs/common';

import { AuditService } from './audit/audit.service.js';
import { OutboxService } from './outbox/outbox.service.js';

/**
 * Shared infrastructure every module may use (docs/architecture.md, "Table ownership"): the
 * audit log and the transactional outbox. Its tables are written only through these services.
 */
@Global()
@Module({
  providers: [AuditService, OutboxService],
  exports: [AuditService, OutboxService],
})
export class PlatformModule {}

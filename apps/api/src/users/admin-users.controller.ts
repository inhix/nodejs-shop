import { Controller, Delete, Get, HttpCode, HttpStatus, Inject, Post, Put } from '@nestjs/common';
import {
  adminUserListQuerySchema,
  adminUserListSchema,
  adminUserSchema,
  changeRoleRequestSchema,
  deleteUserRequestSchema,
  idParamsSchema,
} from '@shop/contracts';
import type {
  AdminUser,
  AdminUserList,
  AdminUserListQuery,
  ChangeRoleRequest,
  DeleteUserRequest,
  IdParams,
  User,
} from '@shop/contracts';
import { z } from 'zod';

import { CurrentUser, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams, ValidQuery } from '../http/validation.js';
import { AccountDeletionService } from './account-deletion.service.js';
import { AdminUsersService } from './admin-users.service.js';

/** Staff administration of users (permissions in src/users/permissions.ts). */
@Controller('admin/users')
export class AdminUsersController {
  constructor(
    @Inject(AdminUsersService) private readonly adminUsers: AdminUsersService,
    @Inject(AccountDeletionService) private readonly deletion: AccountDeletionService,
  ) {}

  @Get()
  @RequirePermission('users:read')
  @ResponseSchema(adminUserListSchema)
  list(@ValidQuery(adminUserListQuerySchema) query: AdminUserListQuery): Promise<AdminUserList> {
    return this.adminUsers.list(query);
  }

  @Get(':id')
  @RequirePermission('users:read')
  @ResponseSchema(adminUserSchema)
  get(@ValidParams(idParamsSchema) params: IdParams): Promise<AdminUser> {
    return this.adminUsers.get(params.id);
  }

  @Put(':id/role')
  @RequirePermission('users:manage')
  @ResponseSchema(adminUserSchema)
  changeRole(
    @CurrentUser() actor: User,
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(changeRoleRequestSchema) body: ChangeRoleRequest,
    @RequestId() requestId: string,
  ): Promise<AdminUser> {
    return this.adminUsers.changeRole(actor, params.id, body.role, requestId);
  }

  @Delete(':id/sessions')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('users:manage')
  @ResponseSchema(z.undefined())
  async revokeSessions(
    @CurrentUser() actor: User,
    @ValidParams(idParamsSchema) params: IdParams,
    @RequestId() requestId: string,
  ): Promise<void> {
    await this.adminUsers.revokeSessions(actor, params.id, requestId);
  }

  /** For good, at the customer's request (#597). A POST: it needs the email typed to confirm. */
  @Post(':id/deletion')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('users:manage')
  @ResponseSchema(z.undefined())
  async deleteAccount(
    @CurrentUser() actor: User,
    @ValidParams(idParamsSchema) params: IdParams,
    @ValidBody(deleteUserRequestSchema) body: DeleteUserRequest,
    @RequestId() requestId: string,
  ): Promise<void> {
    await this.deletion.delete(actor, params.id, body.email, requestId);
  }

  @Delete(':id/second-factor')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('users:manage')
  @ResponseSchema(z.undefined())
  async resetSecondFactor(
    @CurrentUser() actor: User,
    @ValidParams(idParamsSchema) params: IdParams,
    @RequestId() requestId: string,
  ): Promise<void> {
    await this.adminUsers.resetSecondFactor(actor, params.id, requestId);
  }
}

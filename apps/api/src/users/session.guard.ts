import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';

import { ACCESS, IGNORES_STALE_SESSION } from '../http/access.js';
import type { Access } from '../http/access.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { hasPermission } from './permissions.js';
import { secondFactorRequired, secondFactorSetupRequired } from './second-factor-problems.js';
import { bearerToken } from './session-policy.js';
import { SESSION_STORE } from './session.store.js';
import type { SessionStore } from './session.store.js';

/**
 * Global guard, deny by default (ADR 0013): resolves the bearer session, then applies the
 * route's access marker. A route without one answers 500 rather than guessing.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  private readonly logger = new Logger(SessionGuard.name);

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(SESSION_STORE) private readonly sessions: SessionStore,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const access = this.reflector.getAllAndOverride<Access | undefined>(ACCESS, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (access === undefined) {
      throw new Error(
        `${context.getClass().name}.${context.getHandler().name} has no access marker (@Public(), @Authenticated() or @RequirePermission())`,
      );
    }

    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const token = bearerToken(request.headers.authorization);
    const auth = token === undefined ? undefined : await this.sessions.authenticate(token);
    if (auth !== undefined) request.auth = auth;

    // A token sent but not valid (expired, revoked, unknown) is not a guest (#185 J8, RFC 6750):
    // a signed-in customer would otherwise see an empty cart and 404 on their own order. The
    // client clears its session and goes on as a guest. No token at all is a guest.
    const ignoresStale = this.reflector.getAllAndOverride<boolean | undefined>(
      IGNORES_STALE_SESSION,
      [context.getHandler(), context.getClass()],
    );
    if (token !== undefined && auth === undefined && ignoresStale !== true) {
      throw new ProblemException(HttpStatus.UNAUTHORIZED, {
        code: 'session_expired',
        detail: 'Your session has ended. Sign in again, or go on without signing in.',
        headers: { 'www-authenticate': 'Bearer error="invalid_token"' },
      });
    }

    if (access === 'public') return true;
    if (auth === undefined) {
      throw new ProblemException(HttpStatus.UNAUTHORIZED, {
        code: 'unauthenticated',
        detail: 'Sign in to continue.',
        headers: { 'www-authenticate': 'Bearer' },
      });
    }
    // The role comes from the users row on every request, so a role change applies at once.
    if (access !== 'authenticated' && !hasPermission(auth.user.role, access.permission)) {
      // Someone probing routes their role does not allow is worth seeing (#145). The route
      // pattern, not the URL: no IDs, no query.
      this.logger.warn(
        {
          userId: auth.user.id,
          ip: request.ip,
          role: auth.user.role,
          permission: access.permission,
          method: request.method,
          route: request.routeOptions.url,
        },
        'Permission denied',
      );
      throw new ProblemException(HttpStatus.FORBIDDEN, {
        code: 'forbidden',
        detail: 'You do not have permission to do this.',
      });
    }
    // The storefront's sign-in gives staff the same session, so this is checked here, for every
    // staff route, and not by the admin app (ADR 0037).
    // Anything but `verified` is refused, so a new state could only refuse too much.
    if (access !== 'authenticated' && auth.secondFactor !== 'verified') {
      this.logger.log(
        {
          userId: auth.user.id,
          ip: request.ip,
          secondFactor: auth.secondFactor,
          method: request.method,
          route: request.routeOptions.url,
        },
        'Staff route refused: second factor missing',
      );
      throw auth.secondFactor === 'setup_required'
        ? secondFactorSetupRequired()
        : secondFactorRequired();
    }
    return true;
  }
}

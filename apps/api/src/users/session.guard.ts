import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';

import { ACCESS } from '../http/access.js';
import type { Access } from '../http/access.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { bearerToken } from './session-policy.js';
import { SESSION_STORE } from './session.store.js';
import type { SessionStore } from './session.store.js';

/**
 * Global guard, deny by default (ADR 0013): resolves the bearer session, then applies the
 * route's access marker. A route without one answers 500 rather than guessing.
 */
@Injectable()
export class SessionGuard implements CanActivate {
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
        `${context.getClass().name}.${context.getHandler().name} has no access marker (@Public() or @Authenticated())`,
      );
    }

    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const token = bearerToken(request.headers.authorization);
    if (token !== undefined) {
      const auth = await this.sessions.authenticate(token);
      if (auth !== undefined) request.auth = auth;
    }

    if (access === 'authenticated' && request.auth === undefined) {
      throw new ProblemException(HttpStatus.UNAUTHORIZED, {
        code: 'unauthenticated',
        detail: 'Sign in to continue.',
        headers: { 'www-authenticate': 'Bearer' },
      });
    }
    return true;
  }
}

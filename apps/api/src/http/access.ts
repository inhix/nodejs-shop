import { createParamDecorator, SetMetadata } from '@nestjs/common';
import type { CustomDecorator, ExecutionContext } from '@nestjs/common';
import type { User } from '@shop/contracts';
import type { FastifyRequest } from 'fastify';

/**
 * Who may call a route (ADR 0013). Every route is marked, on the method or the controller;
 * the global guard answers 500 for an unmarked one, and a test fails on it. 2d adds
 * permission checks.
 */
export type Access = 'public' | 'authenticated';

export const ACCESS = 'shop:access';

/** Anyone may call the route. A valid session, if sent, is still resolved. */
export function Public(): CustomDecorator {
  return SetMetadata(ACCESS, 'public' satisfies Access);
}

/** Only a signed-in user; otherwise 401 `unauthenticated`. */
export function Authenticated(): CustomDecorator {
  return SetMetadata(ACCESS, 'authenticated' satisfies Access);
}

/** The session behind a request, set by the guard. */
export interface RequestAuth {
  readonly user: User;
  readonly sessionId: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: RequestAuth;
  }
}

function requireAuth(context: ExecutionContext): RequestAuth {
  const { auth } = context.switchToHttp().getRequest<FastifyRequest>();
  if (auth === undefined) {
    // Only reachable on a route that is not @Authenticated(): a programming error.
    throw new Error('No session on this request; mark the route @Authenticated()');
  }
  return auth;
}

/** The signed-in user. Use on `@Authenticated()` routes only. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext) => requireAuth(context).user,
);

/** The ID of the current session, e.g. to end it on logout. */
export const CurrentSessionId = createParamDecorator(
  (_data: unknown, context: ExecutionContext) => requireAuth(context).sessionId,
);

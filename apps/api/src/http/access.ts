import { createParamDecorator, SetMetadata } from '@nestjs/common';
import type { CustomDecorator, ExecutionContext } from '@nestjs/common';
import type { SecondFactorState, User } from '@shop/contracts';
import type { FastifyRequest } from 'fastify';

import type { Permission } from '../users/permissions.js';
import type { SessionExpiry } from '../users/session-policy.js';

/**
 * Who may call a route (ADR 0013). Every route is marked, on the method or the controller;
 * the global guard answers 500 for an unmarked one, and a test fails on it.
 */
export type Access = 'public' | 'authenticated' | { readonly permission: Permission };

export const ACCESS = 'shop:access';

/** Anyone may call the route. A valid session, if sent, is still resolved. */
export function Public(): CustomDecorator {
  return SetMetadata(ACCESS, 'public' satisfies Access);
}

export const IGNORES_STALE_SESSION = 'shop:ignores-stale-session';

/**
 * A stale bearer token (expired, revoked or unknown) is ignored here instead of answering 401
 * `session_expired` (#185 J8): signing in or up must work for a client still holding an old one.
 */
export function IgnoresStaleSession(): CustomDecorator {
  return SetMetadata(IGNORES_STALE_SESSION, true);
}

/** Only a signed-in user; otherwise 401 `unauthenticated`. */
export function Authenticated(): CustomDecorator {
  return SetMetadata(ACCESS, 'authenticated' satisfies Access);
}

/**
 * A signed-in user whose role grants the permission (src/users/permissions.ts): 401
 * `unauthenticated` without a session, 403 `forbidden` without the permission, and 403
 * `second_factor_setup_required` or `second_factor_required` until the account has a second factor
 * and this session passed it (ADR 0037).
 */
export function RequirePermission(permission: Permission): CustomDecorator {
  return SetMetadata(ACCESS, { permission } satisfies Access);
}

/** The session behind a request, set by the guard. */
export interface RequestAuth {
  readonly user: User;
  readonly sessionId: string;
  /** The session's expiry after this request extended it, if it did (ADR 0012). */
  readonly expiry: SessionExpiry;
  /** `verified` once this session passed the account's second factor (ADR 0037). */
  readonly secondFactor: SecondFactorState;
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

/** Everything the guard knows of the session. Prefer the narrower decorators below. */
export const CurrentAuth = createParamDecorator((_data: unknown, context: ExecutionContext) =>
  requireAuth(context),
);

/** The session the caller already had, if any: signing in or up on a `@Public()` route ends it. */
export const PreviousAuth = createParamDecorator(
  (_data: unknown, context: ExecutionContext) =>
    context.switchToHttp().getRequest<FastifyRequest>().auth,
);

/** The signed-in user. Use on `@Authenticated()` routes only. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext) => requireAuth(context).user,
);

/** The ID of the current session, e.g. to end it on logout. */
export const CurrentSessionId = createParamDecorator(
  (_data: unknown, context: ExecutionContext) => requireAuth(context).sessionId,
);

/** Who is calling: the client IP (ADR 0014, `TRUST_PROXY`) and the browser's user agent. */
export interface ClientInfo {
  readonly ip: string;
  readonly userAgent: string | undefined;
}

/** The caller's IP and user agent, e.g. for rate limits and the session's device name. */
export const Client = createParamDecorator((_data: unknown, context: ExecutionContext) => {
  const request = context.switchToHttp().getRequest<FastifyRequest>();
  return { ip: request.ip, userAgent: request.headers['user-agent'] } satisfies ClientInfo;
});

/** The request ID (also in the logs and in problem responses), e.g. for the audit log. */
export const RequestId = createParamDecorator(
  (_data: unknown, context: ExecutionContext) =>
    context.switchToHttp().getRequest<FastifyRequest>().id,
);

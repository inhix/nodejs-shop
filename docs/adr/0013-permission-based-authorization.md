# 0013. Permission-based authorization

- Status: Accepted
- Date: 2026-12-01

## Context

The shop has three kinds of users: customers, staff who run daily operations, and admins who
also manage staff. CLAUDE.md requires an authorization check on every resource access, not
only authentication. Phase 4 adds actions with very different risk (editing a product
versus issuing a refund), and a shop owner may later want staff with narrower rights.

## Decision

- `users.role` is one of `customer | staff | admin` (`text` with a `CHECK`).
- Permissions are named `<resource>:<action>` (for example `catalog:write`,
  `orders:refund`, `users:manage`). The users module defines them as a constant list and
  maps each role to its permissions in code; `admin` has all of them. The initial list is
  set in the PR that adds the guard.
- Guards check permissions, never roles: `@RequirePermission('catalog:write')`.
- **Deny by default:** a global guard rejects every route unless it is marked
  `@Public()`, `@Authenticated()` or `@RequirePermission(...)`. A test fails if any route
  has none of these.
- Ownership is not a permission. Rules like "a customer reads only their own orders" are
  checked in the owning service with the current user's ID.
- Responses: no or invalid session -> 401; signed in but missing the permission -> 403;
  another user's resource -> 404, so its existence is not revealed.
- Only `users:manage` can change roles, and no one can change their own role.

## Consequences

- Adding a role, or adjusting what staff may do, is a change to one map, and every guarded
  route follows it.
- A forgotten decorator fails a test instead of exposing a route.
- Roles and permissions are not editable at runtime; changing them needs a deploy.
- Revisit when the owner needs per-person staff permissions: move the map into tables
  without changing the guards.

## Alternatives considered

- **Role checks in guards** (`@Roles('staff')`): simplest, but every route then encodes who
  may call it, and adding a role or splitting staff rights means editing many routes.
- **Permissions stored in the database per staff member** (as Shopify's staff permissions
  and Magento's admin roles work): flexible, but needs an admin UI and more tables than a
  three-role shop uses. It is the upgrade path above.
- **Attribute-based access control library (e.g. CASL):** expressive, but a dependency and
  a policy language for rules that a role map and ownership checks already cover.

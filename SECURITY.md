# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Report privately through GitHub: **Security** tab → **Report a vulnerability**
(<https://github.com/inhix/nodejs-shop/security/advisories/new>). Include what you found,
how to reproduce it, and the impact you expect. You will get a reply within a few days.

## Supported versions

Only the `main` branch is supported. There are no released versions yet.

## How this repository is checked

- CodeQL scans the code on every pull request and weekly.
- Trivy scans the API, storefront and admin images on every pull request and weekly.
- Dependency review blocks pull requests that add vulnerable or strong-copyleft dependencies.
- Renovate (the GitHub app) opens ordinary dependency updates in the first week of each month:
  all small ones together in one PR, Next.js in its own (ADR 0008 asks for a check by hand), and a
  new major version only when it is ticked in the dependency dashboard. Fixes for known vulnerabilities in our direct dependencies come at once, on
  any day. Only versions at least 7 days old are installed. A weekly `pnpm audit` fails on high or critical advisories in any dependency,
  dev tooling included.
- Secret scanning with push protection is enabled; GitHub Actions are pinned by commit SHA.

The security review of December 2026 against OWASP ASVS 5.0.0 is in
[`docs/security-review.md`](docs/security-review.md); the shop's keys and the personal data it keeps
are in [`docs/security-data-and-keys.md`](docs/security-data-and-keys.md).

## How fast weaknesses are fixed

Counted from the day the advisory is published, or a report reaches us, until the fix is on `main`
(and in production, once there is one):

| Severity                  | At most |
| ------------------------- | ------- |
| Critical                  | 2 days  |
| High                      | 7 days  |
| Moderate                  | 30 days |
| Low, and ordinary updates | 90 days |

- The severity is the advisory's. It may be lowered when the shop cannot reach the vulnerable code;
  the reason is written in the pull request or next to the ignored entry, with an expiry date.
- The owner checks once a week: Renovate's pull requests with the `security` label, the Dependabot and code scanning alerts,
  and the weekly runs of the CI and CodeQL workflows.
- If no fix exists in time, the affected part is switched off or the risk is written down and
  checked again every week.

## Urgent security fixes

pnpm installs only versions published at least 7 days ago (`minimumReleaseAge` in
`pnpm-workspace.yaml`), which also delays a security fix by up to a week. When a fix cannot
wait, with the owner's approval:

1. Add that exact version to `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`, with a
   comment giving the advisory and the date it may be removed (7 days after publication).
2. Update the dependency (`pnpm update -r <package>`), and commit the lockfile in the same PR.
3. Remove the exclusion once that date has passed.

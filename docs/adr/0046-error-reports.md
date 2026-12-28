# 0046. Unexpected errors are reported to Sentry, without personal data

- Status: Accepted
- Date: 2026-12-27

## Context

A job that fails for good emails the staff (ADR 0023). Every other unexpected error is only a line in the
logs, and nobody reads those until a customer complains. The real shop runs on its own server (ADR 0043),
so the solution must not need AWS.

## Decision

**Unexpected errors go to Sentry when `SENTRY_DSN` is set.** It groups equal errors, keeps their history and
emails about new ones. The address can also be that of a tool that understands the same format, such as
Bugsink or GlitchTip, on one's own server. Without it nothing is sent.

**Only from our servers:** the API, the worker, and the server side of both sites. Browsers load nothing
more and send nothing.

**A report has only what finds the error:** the error's type and code, the places in our code, our own fixed
text, the kind of page (`/orders/:id`), the job, the request ID and the version. An error's message is
never sent: database errors and those of libraries quote values, and customers type names, phones and
addresses. The message is in our own log, found by the request ID. The last step before sending rebuilds the
report from a list of allowed fields (`packages/error-reports`).

**Every logged error is reported.** One hook in the API's and the worker's logger does it, so no place in the
code has to remember it. The sites use Next.js's `onRequestError`, which hears of pages and route handlers only.
So `proxy.ts` reports its own errors, and the API client reports when the API gives no answer, which the
forms turn into a message to the visitor (#686). Not reported: a promise nobody waits for, and work after
the answer (`after()`), which has to catch its own errors.

**The same error is sent once in ten minutes:** the same type, code, route and place, both the topmost and
the topmost in our own code. Otherwise an outage would use up the free plan's 5,000
reports a month within hours.

## Consequences

- `logger.error` now means "someone has to look at this". Expected refusals are warnings or less.
- Finding out what happened takes two steps: the report, then the log with its request ID.
- Counts in Sentry are too low when an error repeats quickly.
- Errors in customers' browsers stay unseen.
- The sites' reports name places in compiled files. Readable ones would need source maps in the images; the
  page's kind and the log's own entry are there to find it with.
- A program that stops waits up to two seconds for its last reports. After a crash (an error nothing caught)
  it therefore runs on that long: usually well under a second, two when Sentry does not answer. The API may
  answer requests and the worker may begin a job in that time; both are made to be cut off at any moment.

## Alternatives considered

- **`@sentry/node`, Sentry's usual package:** 70 MB in every image, with a command-line program and build
  tools, and it collects data by itself. We use `@sentry/core`, the part that all of Sentry's packages are
  built on: 16 MB, and it sends only what we give it.
- **Our own sender without a package:** a small format today, but ours to follow when it changes, along with
  the parsing of stack traces and Sentry's answers when it is overloaded.
- **Only emails for serious errors:** no outside service, but no grouping and no history, and an outage
  fills the inbox.
- **Browsers too:** finds more, but makes every page heavier, sends data from customers' devices and belongs
  in the privacy policy.
- **OpenTelemetry:** follows requests through all programs. One person and four programs do not need that
  yet; the request ID already connects their logs.

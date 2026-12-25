# 0039. Administrators send requests to the developer through the helper

- Status: Accepted
- Date: 2026-12-25

## Context

Administrators will miss features and find faults. The owner wants those to reach the developer as
GitHub issues that are easy to understand, not in the words of someone in a hurry, and only from
administrators (#549). The helper (ADR 0038) already talks with them, but it must not be able to do
anything by itself, and it can be talked into things.

## Decision

**The helper drafts, a person sends.** Claude gets one more tool, `draft_request`, which only puts a
draft in front of the administrator: idea or problem, a title, the text, a short English version. The
form also shows what they wrote in the chat, which goes along unless they remove it. Everything the
developer will get can be read and changed there. Only the button «Надіслати» calls
`POST /admin/assistant/requests`; that route knows nothing of Claude.

**It checks the guide first,** so a request for something the shop can already do becomes an
explanation, and asks one or two questions if something important is missing.

**Administrators only:** permission `requests:send`, checked by the API. For others Claude does not
get the tool and sends them to an administrator. At most 10 a day each (ADR 0014).

**The issue names nobody,** because a repository can be public. The audit log has who sent which
number (`developer_request.sent`).

**Sent at once, never retried.** A person is waiting, and GitHub has no idempotency key. A refusal is
"not sent"; no answer is "may have been sent, ask before sending again".

**Settings:** `REQUESTS_GITHUB_REPOSITORY` and `REQUESTS_GITHUB_TOKEN`, a token that may only write
that repository's issues. Without them there are no requests, and the helper says to tell the owner.
GitHub sits behind the interface `RequestTracker`.

## Consequences

- Without an Anthropic key there is no chat, so no requests either.
- The shop does not show what became of a request; the link opens the issue, for those with access.
- The stand-in for Claude drafts from a message that begins with "Ідея:" or "Проблема:"
  (`src/dev/fake-claude-drafts.ts`). A stand-in for GitHub keeps development away from real issues.

## Alternatives considered

- **Claude creates the issue itself.** One step less, but a misunderstanding or a trick in a text
  would then reach a possibly public place unseen.
- **A plain form without Claude.** It works without a key, but gives the developer what the owner
  wanted to avoid. It can be added later on the same route.
- **An outbox event and a queued job.** It would survive an outage of GitHub, but the text would have
  to be stored, and the administrator would not learn the number. They can simply try again.
- **An email to the developer.** Nothing to follow or close.

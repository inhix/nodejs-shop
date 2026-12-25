# 0038. A helper for staff that answers from the guide, with Claude

- Status: Accepted
- Date: 2026-12-25

## Context

People who are not technical will run the shop, and the owner cannot answer every "how do I…?"
(#549). The staff guide (#550) has the answers, but one has to find them. The owner wants staff to
ask in their own words.

A language model can be wrong, can be talked into things by text it reads, costs money per question,
and sends what it is given to another company.

## Decision

**A chat in the admin, answering from the guide only.** Claude (`claude-opus-5-6`) gets the rules, the
list of the guide's questions, and the topics about the page the person is on. One lookup,
`open_topic`, gives it any other topic. When the guide has no answer it must say so.

**It can only read.** It has no way to change anything: it explains, and a person presses the button.
So the worst a wrong or tricked answer can do is to be wrong. Later lookups (orders, stock) are added
the same way: a fixed list, each through its module's service, which decides what may be seen.
Never SQL, never a shell.

**No personal data.** Claude gets the question, the conversation, the guide, the person's role and the
page's section, never a name or an order's ID. The chat asks staff not to write customers' details.
The shop stores no conversation: the browser holds it and sends it along. Logs have token counts,
never texts. Anthropic keeps requests for 30 days, which this model requires.

**The API calls Claude**, in a module of its own (`assistant`, no tables), behind the interface
`TextAssistant`, with Anthropic's official library. Route: `POST /admin/assistant/questions`,
permission `assistant:use` (staff and administrators), streamed as one JSON event a line. An answer
that fails half-way ends with an event saying so, because the status code has already been sent.

**Limits:** 30 questions an hour for each person (ADR 0014), three rounds of lookups and 90 seconds an
answer, and a monthly limit in the Anthropic account. When the browser goes away, Claude is stopped.
Without `ANTHROPIC_API_KEY` there is no helper, in production too: nothing else depends on it.

## Consequences

- The guide must stay right: it is now also what the helper says. A test checks the names in it.
- `@anthropic-ai/sdk` is a new dependency (approved in #549).
- Tests and development use `src/dev/fake-claude.ts`. They cannot tell whether real answers are good;
  someone has to ask it real questions before launch.
- Another model or company means another `TextAssistant`.

## Alternatives considered

- **An agent with access to the server, the database or the code.** It could answer more, and one
  hidden instruction in a customer's text could then do real harm. Code also says what is possible, not
  what staff should do. A search in a copy of the code stays possible later.
- **The whole guide in every request.** Simpler, but several times the price for a single question.
- **Storing conversations** to see what staff ask. Useful, but it would keep whatever they type about
  customers.
- **Calling Claude from Next.js.** The key, limits and permissions belong in the API (CLAUDE.md).
- **A search in the guide without a model.** No cost, but staff must already know the right word.

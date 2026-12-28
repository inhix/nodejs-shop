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

**It speaks the person's language** (added 2026-12-28, [ADR 0054](0054-language-of-the-admin.md)): Ukrainian or
Russian, as chosen in the admin, with the guide in the same language.

**It can only read.** It has no way to change anything: it explains, and a person presses the button.
So the worst a wrong or tricked answer can do is to be wrong.

**It can look things up in the shop** (added 2026-12-25): one order, what there is to do, products
with their stock, and what is running out (`shop-lookups.ts`). A fixed list, each through the service
behind the matching admin page and with that page's permission. Never SQL, never a shell. What
Claude gets is written out field by field, so a new field never reaches it by itself. Left out:
customers' names and contacts, the city and address, Nova Poshta's status texts (they can name a
place), and everything a person typed on an order, such as the reason for a cancel. An order's
number and its waybill's number are included: staff ask by one and for the other.

**No customers' data.** Claude gets the question, the conversation, the guide, the person's role, the
page's section and what the lookups give, never a name or an order's ID. For "this order" it asks for
`this`, and the API takes the ID from the page's address. The chat asks staff not to write customers' details.
The shop stores no conversation: the browser holds it and sends it along. Logs have token counts,
never texts. Anthropic keeps requests for 30 days, which this model requires.

**It suggests product texts** (added 2026-12-25, #563), from buttons in the product form: write, improve
or shorten the Ukrainian description, or translate the name and description into English or
Russian. Route:
`POST /admin/assistant/product-texts`, permission `catalog:write`, a limit of its own. Claude gets only
what the form says and must not add facts; a field left empty or half typed is not sent. It answers in
a fixed shape (`TextAssistant.compose`), checked against our contract. The API saves nothing: the
person inserts the suggestion and saves the form. Photos are not sent: dearer, and a shade or a fibre
is easily misread.

**The API calls Claude**, in a module of its own (`assistant`, no tables), behind the interface
`TextAssistant`, with Anthropic's official library. Route: `POST /admin/assistant/questions`,
permission `assistant:use` (staff and administrators), streamed as one JSON event a line. An answer
that fails half-way ends with an event saying so, because the status code has already been sent.

**Limits:** 30 questions and 30 product texts an hour for each person (ADR 0014), three rounds of lookups and 90 seconds an
answer, and a monthly limit in the Anthropic account. When the browser goes away, Claude is stopped.
Without `ANTHROPIC_API_KEY` there is no helper, in production too: nothing else depends on it.

## Consequences

- The guide must stay right: it is now also what the helper says. A test checks the names in it.
- `@anthropic-ai/sdk` is a new dependency (approved in #549).
- Tests and development use `src/dev/fake-claude.ts`. They cannot tell whether real answers are good;
  someone has to ask it real questions before launch.
- What is wrong with an order (`orderProblems`) is in `packages/contracts`, and the admin's words for
  statuses and buttons are in `packages/staff-guide`, checked against its texts by a test. So the
  helper and the order's page say the same.
- Text from customers never reaches Claude through a lookup, so nobody outside can give it orders.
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

# Anthropic: Claude's Messages API

Sources, read on 2026-12-25: https://platform.claude.com/docs/en/build-with-claude/streaming,
.../build-with-claude/refusals-and-fallback/server-side-fallback,
.../build-with-claude/structured-outputs, .../build-with-claude/prompt-caching, .../api/errors, .../api/rate-limits,
.../manage-claude/api-and-data-retention, https://www.anthropic.com/supported-countries, and the
types of the official library `@anthropic-ai/sdk` 1.22.0. Short quotes below are verbatim.

Used by `apps/api/src/assistant/claude.assistant.ts` (ADR 0038). We call it only through the
official library.

## Request

- `POST https://api.anthropic.com/v1/messages`. The library sends the key as
  `Authorization: Bearer <key>`.
- Model `claude-opus-5-6`. Its thinking cannot be turned off; `output_config.effort` says how much
  (default `medium`). `max_tokens` includes thinking.
- `system` is a list of texts. `cache_control: {"type": "ephemeral"}` caches everything up to it:
  tools first, then `system`. At least 512 tokens for this model. "By default, the cache has a
  5-minute lifetime", renewed by each use.
- `tools`: name, description and a JSON Schema for the input. The model's input is not to be trusted:
  we check it against our own list.
- `tool_choice`: `auto`, or `none` when it must answer without another call.

## Streamed answer

`stream: true` gives server-sent events: `message_start`, then for each block
`content_block_start`, `content_block_delta`…, `content_block_stop`, then `message_delta` (with
`stop_reason` and the final usage) and `message_stop`. `ping` can come at any time.

- Text: `{"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "…"}}`
- A call: a `tool_use` block with an `id` and `name`, its input in `input_json_delta` pieces, and
  `stop_reason: "tool_use"`. The next request repeats the assistant's turn unchanged, thinking
  included, followed by a user turn with a `tool_result` for each call.
- An error after the answer began is an `error` event; the library turns it into an exception.

| `stop_reason` | For staff |
|---|---|
| `end_turn`, `stop_sequence` | `complete` |
| `max_tokens`, `model_context_window_exceeded` | `cut_off` |
| `refusal` | `refused` |
| anything else | `unavailable` |

## An answer in a fixed shape

- `output_config: {"format": {"type": "json_schema", "schema": {…}}}`. "Claude returns JSON that
  follows your schema in the response's text content block." Streaming works.
- `additionalProperties` must be `false`. `minLength` and `maxLength` are accepted but not enforced:
  "check string lengths in your own code". The library's `betaZodOutputFormat` converts a Zod schema.
- Parse only when `stop_reason` is `end_turn`: "With any other stop reason, the output might not match
  your schema." New here: `schema_enforcement_failed` (the library's types do not list it yet). The
  answer must be thrown away; asking again can work.
- The schema itself is cached "for up to 24 hours since last use": no customer data in it.

## When the model declines

A safety check can decline a harmless question: HTTP 200 with `stop_reason: "refusal"`. With
`fallbacks: "default"` and the beta `server-side-fallback-2026-07-01`, Anthropic asks another model
within the same call. A `fallback` block marks where it took over. "Send the assistant turn back with
its `fallback` block in place", but without the first model's thinking and calls before that block.

## Errors and limits

- 400 `invalid_request_error`, 401 `authentication_error`, 402 `billing_error`, 403
  `permission_error`, 429 `rate_limit_error`, 500 `api_error`, 504 `timeout_error`, 529
  `overloaded_error`.
- "You can also set your own spend limit below your tier's cap to control costs": in the Console
  under Spend limits, monthly. Once reached: HTTP 400 `invalid_request_error`, "You have reached your
  specified API usage limits".
- Prices for this model, per million tokens: input $4, writing the cache $5, reading it $0.20,
  output $20.

## Data

- This model needs 30-day retention of requests and answers. An organization without it gets a 400.
- Ukraine is supported "(except Crimea, Donetsk, Kherson, Luhansk, and Zaporizhzhia regions)".

## Unclear in the docs

- How much the fallback costs in practice: it bills at the other model's prices. Watch the logged
  token counts after launch.
- Whether `fallbacks` works together with `output_config.format`: neither page mentions the other. Try
  one product text with the real key before launch.
- Not yet tried with a real key: everything here was tested against `apps/api/src/dev/fake-claude.ts`.

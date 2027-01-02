import { z } from 'zod';

const TIMEOUT_MS = 10_000;

const answerSchema = z.looseObject({
  ok: z.boolean(),
  result: z.unknown().optional(),
  description: z.string().optional(),
  error_code: z.int().optional(),
  parameters: z
    .looseObject({ migrate_to_chat_id: z.int().optional(), retry_after: z.int().optional() })
    .optional(),
});

export interface TelegramOptions {
  readonly baseUrl: string;
  /** A credential, and part of every address: never logged, and never in an error. */
  readonly token: string;
}

/** Telegram refused a call, or did not answer it (docs/vendor/telegram/bot-api.md). */
export class TelegramError extends Error {
  /** Telegram's `error_code`, else the HTTP status; `null` when no answer came. */
  readonly code: number | null;
  /** The group's new ID, when it has become a supergroup. */
  readonly movedTo: number | undefined;

  constructor(code: number | null, description: string, movedTo?: number) {
    super(
      code === null
        ? 'Telegram did not answer'
        : `Telegram answered ${String(code)}: ${description}`,
    );
    this.name = 'TelegramError';
    this.code = code;
    this.movedTo = movedTo;
  }
}

/** One call of the Bot API; its `result`, or a `TelegramError`. */
export async function callTelegram<T>(
  { baseUrl, token }: TelegramOptions,
  method: 'getMe' | 'getUpdates' | 'sendMessage',
  parameters: object,
  result: z.ZodType<T>,
): Promise<T> {
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(`${baseUrl}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(parameters),
      // The token must not follow a redirect to another host (#605).
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    body = await response.json().catch(() => undefined);
  } catch {
    // Without the cause, which may name the address.
    throw new TelegramError(null, '');
  }
  const answer = answerSchema.safeParse(body);
  if (!answer.success) throw new TelegramError(response.status, 'no readable answer');
  const { ok, error_code: code, description, parameters: hints } = answer.data;
  if (!ok || !response.ok) {
    throw new TelegramError(
      code ?? response.status,
      description ?? 'no reason given',
      hints?.migrate_to_chat_id,
    );
  }
  const parsed = result.safeParse(answer.data.result);
  if (!parsed.success) throw new TelegramError(response.status, 'an unexpected result');
  return parsed.data;
}

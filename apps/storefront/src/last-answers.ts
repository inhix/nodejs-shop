import 'server-only';

/** An API answer read to the end, so it can be shown more than once. */
export interface Answer {
  readonly status: number;
  readonly headers: Headers;
  readonly body: string;
}

/** Someone waits while an old answer is refreshed: an API that hangs counts as down after this. */
const TIMEOUT_MS = 5_000;
/** A few kilobytes each, so some megabytes at most. */
const MAX_ANSWERS = 1_000;

/** The last good answer of each address, kept in this process for when the API is down. */
const answers = new Map<string, Answer>();

export function lastAnswer(request: Request): Answer | undefined {
  return answers.get(request.url);
}

/** The API is in trouble, or refuses this server for now: that says nothing about the data. */
export function isOutage({ status }: Answer): boolean {
  return status >= 500 || status === 429;
}

/** Asks the API within a time limit. Remembers a good answer, and forgets what it says is gone. */
export async function ask(request: Request, init: RequestInit): Promise<Answer> {
  // The limit goes into the request: Next.js ignores a signal in `fetch`'s second argument.
  const limited = new Request(request, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  const response = await fetch(limited, init);
  // Only what the callers read: the body is already decoded, so its length and encoding are not.
  const headers = new Headers();
  for (const name of ['content-type', 'retry-after']) {
    const value = response.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const answer = { status: response.status, headers, body: await response.text() };
  if (answer.status === 200) remember(request.url, answer);
  else if (!isOutage(answer)) answers.delete(request.url);
  return answer;
}

function remember(url: string, answer: Answer): void {
  // Written again at the end, so the first is the one refreshed longest ago.
  answers.delete(url);
  answers.set(url, answer);
  for (const oldest of answers.keys()) {
    if (answers.size <= MAX_ANSWERS) break;
    answers.delete(oldest);
  }
}

export function toResponse({ status, headers, body }: Answer): Response {
  return new Response(body, { status, headers });
}

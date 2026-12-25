import { EmailSendError } from '../email-sender.js';
import type { EmailMessage, EmailSender } from '../email-sender.js';

const TIMEOUT_MS = 10_000;

/**
 * Development only (ADR 0023): Mailpit's HTTP send API (docs/vendor/mailpit/send-api.md), so every
 * email shows up in its UI on http://127.0.0.1:8025. Production refuses this sender.
 */
export class MailpitEmailSender implements EmailSender {
  constructor(private readonly baseUrl: string) {}

  async send(message: EmailMessage): Promise<{ messageId: string }> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/api/v1/send`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          From: {
            Email: message.from.address,
            ...(message.from.name !== null && { Name: message.from.name }),
          },
          ReplyTo: [{ Email: message.replyTo }],
          To: [{ Email: message.to }],
          Subject: message.subject,
          Text: message.text,
          HTML: message.html,
          Tags: Object.values(message.tags),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new EmailSendError('Mailpit did not answer (is `pnpm infra:up` running?)', {
        code: 'NoAnswer',
        retryable: true,
        cause: error,
      });
    }
    if (!response.ok) {
      throw new EmailSendError(`Mailpit answered HTTP ${String(response.status)}`, {
        code: `HTTP${String(response.status)}`,
        retryable: response.status >= 500,
      });
    }
    const body = (await response.json().catch(() => ({}))) as { ID?: unknown };
    return { messageId: typeof body.ID === 'string' ? body.ID : 'mailpit' };
  }
}

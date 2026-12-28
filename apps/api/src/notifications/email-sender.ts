/** One email, provider-neutral (ADR 0023): a sender maps it to SES or Mailpit. */
export interface EmailMessage {
  readonly from: { readonly address: string; readonly name: string | null };
  /** Where an answer goes: the shop's support, since `from` may take no mail (#476 U3), or a
   * customer who wrote to it (#695). */
  readonly replyTo: string;
  /** One recipient: the shop sends each email to one person. */
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  /** e.g. `{ template: 'order_placed' }`: SES email tags, Mailpit tags. */
  readonly tags: Readonly<Record<string, string>>;
}

export interface EmailSender {
  /** Sends it; the provider's message ID. Throws `EmailSendError` when the provider fails. */
  send(message: EmailMessage): Promise<{ readonly messageId: string }>;
}

/** The provider did not take the email. */
export class EmailSendError extends Error {
  /** False only when this message or recipient is refused; otherwise it may go through later. */
  readonly retryable: boolean;
  /** The provider's error name, e.g. `MessageRejected`. */
  readonly code: string;

  constructor(message: string, options: { code: string; retryable: boolean; cause?: unknown }) {
    super(message, { cause: options.cause });
    this.name = 'EmailSendError';
    this.code = options.code;
    this.retryable = options.retryable;
  }
}

/** Injection token: the configured sender, or undefined when email is off (tests). */
export const EMAIL_SENDER = Symbol('EMAIL_SENDER');

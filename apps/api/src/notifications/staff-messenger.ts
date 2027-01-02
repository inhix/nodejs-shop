/** Injection token for the staff's messenger; its value is undefined when none is set up. */
export const STAFF_MESSENGER = Symbol('STAFF_MESSENGER');

/** An alert to the staff's group (ADR 0057). Never a customer's name, contacts or words. */
export interface StaffMessage {
  readonly text: string;
  /** The page of the admin it is about. */
  readonly link: { readonly label: string; readonly url: string } | null;
  /** Arrives without a sound: the shop is closed. */
  readonly silent: boolean;
}

/** The messenger did not take the message. */
export class StaffMessageError extends Error {
  /** Whether the same message may be taken later. */
  readonly retryable: boolean;

  constructor(
    message: string,
    { retryable, cause }: { readonly retryable: boolean; readonly cause?: Error },
  ) {
    super(message, { cause });
    this.name = 'StaffMessageError';
    this.retryable = retryable;
  }
}

/** Where staff get alerts. Business code knows this interface, not Telegram. */
export interface StaffMessenger {
  /** Resolves once the messenger has the message; otherwise throws `StaffMessageError`. */
  send(message: StaffMessage): Promise<void>;
}

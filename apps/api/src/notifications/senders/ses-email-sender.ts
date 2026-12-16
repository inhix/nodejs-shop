import { SendEmailCommand } from '@aws-sdk/client-sesv2';
import type { SESv2Client } from '@aws-sdk/client-sesv2';

import { EmailSendError } from '../email-sender.js';
import type { EmailMessage, EmailSender } from '../email-sender.js';

/**
 * Errors worth another try (docs/vendor/aws/ses.md, "Errors"): decided by name, never by status
 * (`ThrottlingException` is a 400). Anything else (rejected content, an unverified identity, a
 * paused account) fails at once.
 */
const RETRYABLE = new Set([
  'TooManyRequestsException',
  'ThrottlingException',
  'InternalFailure',
  'ServiceUnavailable',
  'RequestTimeoutException',
]);

/**
 * Amazon SES v2 `SendEmail` (ADR 0023): credentials from the ECS task role through the SDK's
 * default chain; the configuration set when there is one (bounce and complaint events, Phase 8).
 */
export class SesEmailSender implements EmailSender {
  constructor(
    private readonly client: SESv2Client,
    private readonly configurationSet: string | undefined,
  ) {}

  async send(message: EmailMessage): Promise<{ messageId: string }> {
    const from =
      message.from.name === null
        ? message.from.address
        : `${quoteName(message.from.name)} <${message.from.address}>`;
    try {
      const answer = await this.client.send(
        new SendEmailCommand({
          FromEmailAddress: from,
          Destination: { ToAddresses: [message.to] },
          Content: {
            Simple: {
              Subject: { Data: message.subject, Charset: 'UTF-8' },
              Body: {
                Text: { Data: message.text, Charset: 'UTF-8' },
                Html: { Data: message.html, Charset: 'UTF-8' },
              },
            },
          },
          EmailTags: Object.entries(message.tags).map(([Name, Value]) => ({ Name, Value })),
          ...(this.configurationSet !== undefined && {
            ConfigurationSetName: this.configurationSet,
          }),
        }),
      );
      if (answer.MessageId === undefined) {
        throw new EmailSendError('SES answered without a MessageId', {
          code: 'NoMessageId',
          retryable: false,
        });
      }
      return { messageId: answer.MessageId };
    } catch (error) {
      if (error instanceof EmailSendError) throw error;
      const name = error instanceof Error ? error.name : 'UnknownError';
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata
        ?.httpStatusCode;
      // No status at all: no answer (a network error or a timeout).
      const retryable = RETRYABLE.has(name) || status === undefined || status >= 500;
      // Never the message: SES may echo the address back.
      throw new EmailSendError(`SES refused the email: ${name}`, {
        code: name,
        retryable,
        cause: error,
      });
    }
  }
}

/** A display name as a quoted string, so commas and the like stay part of it. */
function quoteName(name: string): string {
  return `"${name.replace(/["\\\\]/g, '\\$&')}"`;
}

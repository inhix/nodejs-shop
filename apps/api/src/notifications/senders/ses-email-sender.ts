import { SendEmailCommand, SESv2ServiceException } from '@aws-sdk/client-sesv2';
import type { SESv2Client } from '@aws-sdk/client-sesv2';

import { EmailSendError } from '../email-sender.js';
import type { EmailMessage, EmailSender } from '../email-sender.js';

/**
 * The refusals of this message or its recipient (docs/vendor/aws/ses.md, "Errors"): another try
 * gets the same answer. Decided by name, never by status (`ThrottlingException` is a 400).
 * Everything else, known or not, is about the account or the service (paused, no permission, a
 * missing DNS record, throttling) and may pass, so the email waits (#476 U2).
 */
const REFUSED = new Set(['MessageRejected', 'BadRequestException']);

/** SES also words account problems as a refused message; these texts are documented there. */
const ACCOUNT_PROBLEM = /not verified|account is paused|configuration set/i;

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
        : `${displayName(message.from.name)} <${message.from.address}>`;
    try {
      const answer = await this.client.send(
        new SendEmailCommand({
          FromEmailAddress: from,
          Destination: { ToAddresses: [message.to] },
          ReplyToAddresses: [message.replyTo],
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
      const text = error instanceof Error ? error.message : '';
      const accountProblem = ACCOUNT_PROBLEM.exec(text)?.[0];
      const retryable = !REFUSED.has(name) || accountProblem !== undefined;
      // Never SES's own text, nor the error as the cause: it may echo the address back, and causes
      // are logged too (#476 U11).
      const details = [...requestDetails(error), accountProblem].filter((it) => it !== undefined);
      throw new EmailSendError(
        `SES refused the email: ${name}${details.length === 0 ? '' : ` (${details.join(', ')})`}`,
        { code: name, retryable },
      );
    }
  }
}

/** What finds a failed call again without its text: HTTP status, request ID or network code. */
function requestDetails(error: unknown): (string | undefined)[] {
  if (error instanceof SESv2ServiceException) {
    const { httpStatusCode, requestId } = error.$metadata;
    return [
      httpStatusCode === undefined ? undefined : `HTTP ${String(httpStatusCode)}`,
      requestId === undefined ? undefined : `request ${requestId}`,
    ];
  }
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return [typeof code === 'string' ? code : undefined];
}

/** RFC 2047: an encoded word is at most 75 characters, here 12 of them `=?UTF-8?B?` and `?=`. */
const ENCODED_WORD_BYTES = 45;

/**
 * A display name in ASCII, which SES requires (docs/vendor/aws/ses.md, #476 U6): a quoted string,
 * so commas and the like stay part of it, or MIME encoded words. Words are cut between
 * characters, and the space between two of them is not part of the name.
 */
function displayName(name: string): string {
  if (!/^[\x20-\x7e]*$/.test(name)) {
    const words = [''];
    for (const character of name) {
      const longer = `${words.at(-1) ?? ''}${character}`;
      if (Buffer.byteLength(longer) > ENCODED_WORD_BYTES) words.push(character);
      else words[words.length - 1] = longer;
    }
    return words.map((word) => `=?UTF-8?B?${Buffer.from(word).toString('base64')}?=`).join(' ');
  }
  return `"${name.replace(/["\\\\]/g, '\\$&')}"`;
}

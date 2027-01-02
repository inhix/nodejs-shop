import type { Locale } from '@shop/contracts';

import { greeting } from './format.js';
import type { RenderedEmail } from './format.js';
import { button, customerEmail, paragraph, smallPrint } from './layout.js';
import type { EmailFrame } from './layout.js';

export interface EmailVerificationInput {
  readonly frame: EmailFrame;
  readonly locale: Locale;
  /** `{STOREFRONT_URL}/verify-email#token=…`: the token never reaches a server log. */
  readonly verifyUrl: string;
}

const TEXT = {
  uk: {
    subject: 'Підтвердіть свою електронну пошту',
    body: 'Щоб підтвердити, що це ваша адреса, перейдіть за посиланням:',
    button: 'Підтвердити пошту',
    expiry: 'Посилання діє 24 години.',
    ignore: 'Якщо ви не реєструвалися в нашому магазині, просто проігноруйте цей лист.',
  },
  en: {
    subject: 'Confirm your email address',
    body: 'To confirm this address is yours, follow the link:',
    button: 'Confirm email',
    expiry: 'The link works for 24 hours.',
    ignore: 'If you did not sign up at our shop, just ignore this email.',
  },
  ru: {
    subject: 'Подтвердите свою электронную почту',
    body: 'Чтобы подтвердить, что это ваш адрес, перейдите по ссылке:',
    button: 'Подтвердить почту',
    expiry: 'Ссылка действует 24 часа.',
    ignore:
      'Если вы не регистрировались в нашем магазине, просто не обращайте внимания на это письмо.',
  },
} as const;

/**
 * The verification email (`user.verification_requested`, #267). Never with a name: the address is
 * unconfirmed, so the name may be a stranger's text (#476 U4).
 */
export function renderEmailVerification(input: EmailVerificationInput): RenderedEmail {
  const t = TEXT[input.locale];
  const hello = greeting(input.locale, null);
  return customerEmail(input.frame, input.locale, {
    subject: t.subject,
    text: [hello, '', t.body, input.verifyUrl, '', t.expiry, t.ignore],
    html: [
      paragraph(hello),
      paragraph(t.body),
      button(input.verifyUrl, t.button),
      smallPrint(t.expiry),
      smallPrint(t.ignore),
    ],
  });
}

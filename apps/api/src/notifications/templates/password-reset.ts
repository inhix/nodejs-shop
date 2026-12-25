import type { Locale } from '@shop/contracts';

import { escapeHtml, greeting, htmlLayout } from './format.js';
import type { RenderedEmail } from './format.js';

export interface PasswordResetInput {
  readonly locale: Locale;
  /** `null`: greeted without a name. */
  readonly firstName: string | null;
  /** `{STOREFRONT_URL}/reset-password#token=…`: the token never reaches a server log. */
  readonly resetUrl: string;
  /** Why it is sent, when the person did not ask for it. */
  readonly reason?: 'second_factor_reset' | undefined;
}

const TEXT = {
  uk: {
    subject: 'Відновлення пароля',
    body: 'Ми отримали запит на зміну пароля до вашого облікового запису. Щоб задати новий пароль, перейдіть за посиланням:',
    button: 'Задати новий пароль',
    expiry: 'Посилання діє одну годину і спрацює лише один раз.',
    ignore:
      'Якщо ви не просили змінити пароль, просто проігноруйте цей лист: пароль залишиться тим самим.',
    ended: {
      subject: 'Задайте новий пароль',
      body: 'Адміністратор вимкнув двоетапний вхід для вашого облікового запису працівника, тому старий пароль більше не діє. Щоб задати новий, перейдіть за посиланням:',
      ignore:
        'Якщо не встигнете, на сторінці входу в магазин натисніть «Забули пароль?», і ми надішлемо нове. З новим паролем увійдіть в адмін-панель і одразу налаштуйте двоетапний вхід на своєму телефоні. Якщо ви про це не просили, повідомте адміністратора магазину.',
    },
  },
  en: {
    subject: 'Reset your password',
    body: 'We received a request to change the password of your account. To set a new password, follow the link:',
    button: 'Set a new password',
    expiry: 'The link works for one hour, and only once.',
    ignore:
      'If you did not ask to change your password, just ignore this email: it stays the same.',
    ended: {
      subject: 'Set a new password',
      body: 'An administrator turned off two-step sign-in for your staff account, so your old password no longer works. To set a new one, follow the link:',
      ignore:
        'If the hour runs out, choose "Forgot your password?" on the shop\'s sign-in page and we will send another. Then sign in to the admin panel with the new password and set up two-step sign-in on your phone at once. If you did not ask for this, tell the shop administrator.',
    },
  },
} as const;

/** The password reset email (`user.password_reset_requested`). */
export function renderPasswordReset(input: PasswordResetInput): RenderedEmail {
  const texts = TEXT[input.locale];
  const t = input.reason === undefined ? texts : { ...texts, ...texts.ended };
  const text = [
    greeting(input.locale, input.firstName),
    '',
    t.body,
    input.resetUrl,
    '',
    t.expiry,
    t.ignore,
  ].join('\n');
  const html = htmlLayout(
    input.locale,
    t.subject,
    `<p>${escapeHtml(greeting(input.locale, input.firstName))}</p>
<p>${escapeHtml(t.body)}</p>
<p><a href="${escapeHtml(input.resetUrl)}">${escapeHtml(t.button)}</a></p>
<p>${escapeHtml(t.expiry)}</p>
<p>${escapeHtml(t.ignore)}</p>`,
  );
  return { subject: t.subject, text, html };
}

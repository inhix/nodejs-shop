import type { Locale } from '@shop/contracts';

import type { PasswordChange } from '../../users/users.events.js';
import { escapeHtml, formatKyivTime, greeting, htmlLayout } from './format.js';
import type { RenderedEmail } from './format.js';

export interface PasswordChangedInput {
  readonly locale: Locale;
  /** `null`: greeted without a name. */
  readonly firstName: string | null;
  readonly change: PasswordChange;
  /** When it happened (ISO 8601); the email may arrive later. */
  readonly at: string;
  /** The storefront's page for asking for a new password. */
  readonly newPasswordUrl: string;
}

interface Texts {
  readonly subject: string;
  readonly changes: Readonly<Record<PasswordChange, string>>;
  readonly when: (time: string) => string;
  readonly wasYou: string;
  readonly notYou: string;
  readonly button: string;
  readonly help: string;
}

const TEXT: Readonly<Record<Locale, Texts>> = {
  uk: {
    subject: 'Ваш пароль змінено',
    changes: {
      changed:
        'Пароль до вашого облікового запису змінено. На всіх інших пристроях потрібно увійти знову.',
      reset:
        'Для вашого облікового запису задано новий пароль за посиланням із листа. На всіх пристроях потрібно увійти знову.',
    },
    when: (time) => `Час: ${time} (Київ).`,
    wasYou: 'Якщо це зробили ви, усе гаразд.',
    notYou: 'Якщо це були не ви, одразу задайте новий пароль:',
    button: 'Задати новий пароль',
    help: 'Не виходить? Просто дайте відповідь на цей лист, і ми допоможемо.',
  },
  en: {
    subject: 'Your password was changed',
    changes: {
      changed:
        'The password for your account was changed. Every other device has to sign in again.',
      reset:
        'A new password was set for your account through an emailed link. Every device has to sign in again.',
    },
    when: (time) => `Time: ${time} (Kyiv).`,
    wasYou: 'If this was you, there is nothing to do.',
    notYou: 'If it was not you, set a new password at once:',
    button: 'Set a new password',
    help: 'Having trouble? Reply to this email and we will help.',
  },
  ru: {
    subject: 'Ваш пароль изменён',
    changes: {
      changed: 'Пароль от вашего аккаунта изменён. На всех других устройствах нужно войти снова.',
      reset:
        'Для вашего аккаунта задан новый пароль по ссылке из письма. На всех устройствах нужно войти снова.',
    },
    when: (time) => `Время: ${time} (Киев).`,
    wasYou: 'Если это сделали вы, всё в порядке.',
    notYou: 'Если это были не вы, сразу задайте новый пароль:',
    button: 'Задать новый пароль',
    help: 'Не получается? Просто ответьте на это письмо, и мы поможем.',
  },
};

/** The email about a changed password. Never the password or a link that signs in. */
export function renderPasswordChanged(input: PasswordChangedInput): RenderedEmail {
  const t = TEXT[input.locale];
  const body = t.changes[input.change];
  const hello = greeting(input.locale, input.firstName);
  const when = t.when(formatKyivTime(input.at, input.locale));
  const text = [
    hello,
    '',
    body,
    when,
    '',
    t.wasYou,
    '',
    t.notYou,
    input.newPasswordUrl,
    '',
    t.help,
  ].join('\n');
  const html = htmlLayout(
    input.locale,
    t.subject,
    `<p>${escapeHtml(hello)}</p>
<p>${escapeHtml(body)}<br>${escapeHtml(when)}</p>
<p>${escapeHtml(t.wasYou)}</p>
<p>${escapeHtml(t.notYou)}<br><a href="${escapeHtml(input.newPasswordUrl)}">${escapeHtml(t.button)}</a></p>
<p>${escapeHtml(t.help)}</p>`,
  );
  return { subject: t.subject, text, html };
}

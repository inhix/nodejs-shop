import type { Locale } from '@shop/contracts';

import type { SecondFactorChange } from '../../users/users.events.js';
import { escapeHtml, formatKyivTime, greeting, htmlLayout } from './format.js';
import type { RenderedEmail } from './format.js';

export interface SecondFactorChangedInput {
  readonly locale: Locale;
  /** `null`: greeted without a name. */
  readonly firstName: string | null;
  readonly change: SecondFactorChange;
  /** When it happened (ISO 8601); the email may arrive later. */
  readonly at: string;
  /** The storefront's page for asking for a new password. */
  readonly newPasswordUrl: string;
}

interface Texts {
  /** The subject says what happened, for someone who reads only that. */
  readonly changes: Readonly<Record<SecondFactorChange, { subject: string; body: string }>>;
  readonly when: (time: string) => string;
  readonly wasYou: string;
  readonly notYou: string;
  readonly button: string;
  readonly tellAdmin: string;
}

const TEXT: Readonly<Record<Locale, Texts>> = {
  uk: {
    changes: {
      enabled: {
        subject: 'Двоетапний вхід увімкнено',
        body: 'Для вашого облікового запису працівника увімкнено двоетапний вхід. Тепер після пароля потрібен код із застосунку.',
      },
      replaced: {
        subject: 'Двоетапний вхід перенесено на інший телефон',
        body: 'Коди для входу тепер показує інший телефон. Попередній телефон і старі резервні коди більше не діють.',
      },
      reset: {
        subject: 'Двоетапний вхід вимкнено',
        body: 'Адміністратор вимкнув двоетапний вхід для вашого облікового запису, і старий пароль більше не діє. Посилання, щоб задати новий, прийде окремим листом. Потім увійдіть і налаштуйте двоетапний вхід знову.',
      },
      recovery_code_used: {
        subject: 'Вхід із резервним кодом',
        body: 'Хтось увійшов у ваш обліковий запис працівника з резервним кодом. Цей код більше не діє.',
      },
      recovery_codes_replaced: {
        subject: 'Створено нові резервні коди',
        body: 'Для вашого облікового запису працівника створено нові резервні коди. Старі більше не діють.',
      },
    },
    when: (time) => `Час: ${time} (Київ).`,
    wasYou: 'Якщо ви про це знаєте, нічого робити не потрібно.',
    notYou: 'Якщо це були не ви, хтось знає ваш пароль. Одразу задайте новий:',
    button: 'Задати новий пароль',
    tellAdmin: 'І повідомте адміністратора магазину.',
  },
  en: {
    changes: {
      enabled: {
        subject: 'Two-step sign-in was turned on',
        body: 'Two-step sign-in was turned on for your staff account. After the password, it now needs a code from the app.',
      },
      replaced: {
        subject: 'Two-step sign-in was moved to another phone',
        body: 'Another phone now shows the codes for signing in. The earlier phone and the old recovery codes no longer work.',
      },
      reset: {
        subject: 'Two-step sign-in was turned off',
        body: 'An administrator turned off two-step sign-in for your account, and your old password no longer works. A link to set a new one comes in a separate email. Then sign in and set up two-step sign-in again.',
      },
      recovery_code_used: {
        subject: 'Sign-in with a recovery code',
        body: 'Someone signed in to your staff account with a recovery code. That code no longer works.',
      },
      recovery_codes_replaced: {
        subject: 'New recovery codes were created',
        body: 'New recovery codes were created for your staff account. The old ones no longer work.',
      },
    },
    when: (time) => `Time: ${time} (Kyiv).`,
    wasYou: 'If you know about this, there is nothing to do.',
    notYou: 'If it was not you, someone knows your password. Set a new one at once:',
    button: 'Set a new password',
    tellAdmin: 'And tell the shop administrator.',
  },
  ru: {
    changes: {
      enabled: {
        subject: 'Двухэтапный вход включён',
        body: 'Для вашего аккаунта сотрудника включён двухэтапный вход. Теперь после пароля нужен код из приложения.',
      },
      replaced: {
        subject: 'Двухэтапный вход перенесён на другой телефон',
        body: 'Коды для входа теперь показывает другой телефон. Прежний телефон и старые резервные коды больше не действуют.',
      },
      reset: {
        subject: 'Двухэтапный вход отключён',
        body: 'Администратор отключил двухэтапный вход для вашего аккаунта, и старый пароль больше не действует. Ссылка, чтобы задать новый, придёт отдельным письмом. Затем войдите и настройте двухэтапный вход снова.',
      },
      recovery_code_used: {
        subject: 'Вход с резервным кодом',
        body: 'Кто-то вошёл в ваш аккаунт сотрудника с резервным кодом. Этот код больше не действует.',
      },
      recovery_codes_replaced: {
        subject: 'Созданы новые резервные коды',
        body: 'Для вашего аккаунта сотрудника созданы новые резервные коды. Старые больше не действуют.',
      },
    },
    when: (time) => `Время: ${time} (Киев).`,
    wasYou: 'Если вы об этом знаете, ничего делать не нужно.',
    notYou: 'Если это были не вы, кто-то знает ваш пароль. Сразу задайте новый:',
    button: 'Задать новый пароль',
    tellAdmin: 'И сообщите администратору магазина.',
  },
};

/** The email about a change of someone's second factor. Never a code or key. */
export function renderSecondFactorChanged(input: SecondFactorChangedInput): RenderedEmail {
  const t = TEXT[input.locale];
  const { subject, body } = t.changes[input.change];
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
    t.tellAdmin,
  ].join('\n');
  const html = htmlLayout(
    input.locale,
    subject,
    `<p>${escapeHtml(hello)}</p>
<p>${escapeHtml(body)}<br>${escapeHtml(when)}</p>
<p>${escapeHtml(t.wasYou)}</p>
<p>${escapeHtml(t.notYou)}<br><a href="${escapeHtml(input.newPasswordUrl)}">${escapeHtml(t.button)}</a></p>
<p>${escapeHtml(t.tellAdmin)}</p>`,
  );
  return { subject, text, html };
}

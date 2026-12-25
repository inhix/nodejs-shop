import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { AuthenticatorKey } from './authenticator-key';
import { CodeField } from './code-field';
import { CodeForm } from './code-form';
import { ProblemAlert } from './problem-alert';
import { RecoveryCodes } from './recovery-codes';
import { SecondFactorSettings } from './second-factor-settings';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: () => undefined }) }));
vi.mock('./actions', () => ({
  enterCode: () => Promise.resolve({ problem: 'generic' }),
  startSetup: () => Promise.resolve({ problem: 'generic' }),
  confirmSetup: () => Promise.resolve({ problem: 'generic' }),
  replaceRecoveryCodes: () => Promise.resolve({ problem: 'generic' }),
}));

const words = messages.SecondFactor;
const html = (element: ReactElement) =>
  renderToStaticMarkup(
    createElement(NextIntlClientProvider, { locale: 'uk', messages, children: element }),
  );

describe('second factor screens', () => {
  it('offers to change it, or to set it up when the person has none', () => {
    const change = html(createElement(SecondFactorSettings));
    expect(change).toContain(words.overview.replace);
    expect(change).toContain(words.overview.newCodes);
    expect(change).not.toContain(words.setUp.start);
    const setUp = html(
      createElement(SecondFactorSettings, { setUp: { done: false, next: '/orders' } }),
    );
    expect(setUp).toContain(words.setUp.start);
    expect(setUp).not.toContain(words.overview.newCodes);
    // No way past it.
    expect(setUp).not.toContain('/orders');
  });

  it('shows how many recovery codes are left, and how to get new ones', () => {
    const settings = (codesLeft?: number) =>
      html(createElement(SecondFactorSettings, { codesLeft }));
    expect(settings(9)).toContain('Залишилося 9 невикористаних резервних кодів.');
    expect(settings(1)).toContain('Залишився 1 невикористаний резервний код.');
    expect(settings(0)).toContain(words.overview.noCodesLeft);
    expect(settings()).toContain(words.overview.codesUnknown);
    for (const page of [settings(9), settings(0), settings()]) {
      expect(page).toContain(words.overview.codesAdvice);
    }
  });

  it('warns after a lost answer that it may be on, above the form', () => {
    const alert = html(createElement(ProblemAlert, { refused: { problem: 'confirmLost' } }));
    expect(alert).toContain(words.problems.confirmLost);
    expect(words.problems.confirmLost).toMatch(/Не видаляйте записи.*нові резервні коди/);
  });

  it('leads on from the set-up page once it is on', () => {
    const done = html(
      createElement(SecondFactorSettings, { setUp: { done: true, next: '/orders' } }),
    );
    expect(done).toContain('href="/orders"');
    expect(done).not.toContain(words.setUp.start);
  });

  it('draws the QR code itself and shows the key only as text to type', () => {
    const setup = { secret: 'ABCDEFGHIJ', uri: 'otpauth://totp/x?secret=ABCDEFGHIJ' };
    const page = html(createElement(AuthenticatorKey, { setup }));
    expect(page).toContain('<svg');
    expect(page).toContain('ABCD EFGH IJ');
    // Nothing that a browser would request or keep in its history.
    expect(page).not.toMatch(/<img|src=|href=|otpauth/);
  });

  it('shows every recovery code and that they are shown once', () => {
    const codes = ['ABCD-EFGH-IJKL-MNOP', 'QRST-UVWX-YZ23-4567'];
    const page = html(createElement(RecoveryCodes, { codes, onSaved: () => undefined }));
    for (const code of codes) expect(page).toContain(code);
    expect(page).toContain(words.codes.warning);
  });

  it('gives an app code the number keyboard and a recovery code letters', () => {
    const app = html(createElement(CodeForm, { next: '/orders', kind: 'app' }));
    expect(app).toMatch(/inputMode="numeric"/i);
    expect(app).toMatch(/autoComplete="one-time-code"/i);
    expect(app).toContain('value="/orders"');
    const recovery = html(createElement(CodeForm, { next: null, kind: 'recovery' }));
    expect(recovery).toMatch(/inputMode="text"/i);
    expect(recovery).toContain(words.enter.recovery.field);
  });

  it('shows a wrong code at the field and other problems above the form', () => {
    const field = (problem: 'incorrectCode' | 'unavailable') =>
      html(createElement(CodeField, { label: 'x', kind: 'app', refused: { problem } }));
    expect(field('incorrectCode')).toContain(words.problems.incorrectCode);
    expect(field('incorrectCode')).toContain('aria-invalid="true"');
    expect(field('unavailable')).not.toContain(words.problems.unavailable);
    const alert = (refused: { problem: 'incorrectCode' | 'rateLimited'; minutes?: number }) =>
      html(createElement(ProblemAlert, { refused }));
    expect(alert({ problem: 'incorrectCode' })).not.toContain(words.problems.incorrectCode);
    expect(alert({ problem: 'rateLimited', minutes: 11 })).toContain('11 хвилин');
  });
});

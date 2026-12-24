'use client';

import type { SecondFactorSetup } from '@shop/contracts';
import { Badge, Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { confirmSetup, replaceRecoveryCodes, startSetup } from './actions';
import { AuthenticatorKey } from './authenticator-key';
import { CodeField } from './code-field';
import { useProblemMessage } from './problem-alert';
import type { Refused } from './problem';
import { RecoveryCodes } from './recovery-codes';
import { Step, StepForm } from './step';

type CurrentStep =
  | { readonly name: 'overview' }
  | { readonly name: 'password' }
  | { readonly name: 'scan'; readonly setup: SecondFactorSetup }
  | { readonly name: 'newCodes' }
  | { readonly name: 'codes'; readonly codes: readonly string[] };

/**
 * Setting up and changing one's own second factor (ADR 0037). One component for the whole flow:
 * confirming refreshes the page with `enabled` now true, and the recovery codes, which exist only
 * in this component's state, must survive that. Needs JavaScript, unlike the sign-in forms.
 */
export function SecondFactorSettings({ enabled }: { enabled: boolean }) {
  const t = useTranslations('SecondFactor');
  const [step, setStep] = useState<CurrentStep>({ name: 'overview' });
  const cancel = () => {
    setStep({ name: 'overview' });
  };
  const showCodes = (codes: readonly string[]) => {
    setStep({ name: 'codes', codes });
  };

  switch (step.name) {
    case 'overview':
      return <Overview enabled={enabled} onStep={setStep} />;
    case 'password':
      return (
        <Step title={enabled ? t('overview.replace') : t('overview.setUp')}>
          <p className="max-w-prose">{t('password.intro')}</p>
          <StepForm
            send={startSetup}
            onDone={(setup) => {
              setStep({ name: 'scan', setup });
            }}
            onCancel={cancel}
            submit={t('next')}
          >
            {(refused) => <PasswordField refused={refused} />}
          </StepForm>
        </Step>
      );
    case 'scan':
      return (
        <Step title={t('scan.title')}>
          <AuthenticatorKey setup={step.setup} />
          <StepForm
            send={confirmSetup}
            onDone={showCodes}
            onCancel={cancel}
            submit={t('scan.submit')}
          >
            {(refused) => (
              <CodeField
                kind="app"
                label={t('enter.app.field')}
                hint={t('scan.signsOut')}
                refused={refused}
              />
            )}
          </StepForm>
        </Step>
      );
    case 'newCodes':
      return (
        <Step title={t('overview.newCodes')}>
          <p className="max-w-prose">{t('newCodes.intro')}</p>
          <StepForm
            send={replaceRecoveryCodes}
            onDone={showCodes}
            onCancel={cancel}
            submit={t('newCodes.submit')}
          >
            {(refused) => <CodeField kind="app" label={t('enter.app.field')} refused={refused} />}
          </StepForm>
        </Step>
      );
    case 'codes':
      return (
        <Step title={t('codes.title')}>
          <RecoveryCodes codes={step.codes} onSaved={cancel} />
        </Step>
      );
  }
}

function PasswordField({ refused }: { refused: Refused | null }) {
  const t = useTranslations('SecondFactor');
  const error = useProblemMessage(refused, 'field');
  return (
    <FormField
      name="currentPassword"
      type="password"
      autoComplete="current-password"
      required
      label={t('password.field')}
      error={error}
    />
  );
}

interface OverviewProps {
  enabled: boolean;
  onStep: (step: CurrentStep) => void;
}

function Overview({ enabled, onStep }: OverviewProps) {
  const t = useTranslations('SecondFactor.overview');
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold">{t('title')}</h2>
        <Badge variant={enabled ? 'secondary' : 'outline'}>{enabled ? t('on') : t('off')}</Badge>
      </div>
      <p className="max-w-prose">{enabled ? t('introOn') : t('introOff')}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant={enabled ? 'outline' : 'default'}
          className="h-10 px-4"
          onClick={() => {
            onStep({ name: 'password' });
          }}
        >
          {enabled ? t('replace') : t('setUp')}
        </Button>
        {enabled && (
          <Button
            type="button"
            variant="outline"
            className="h-10 px-4"
            onClick={() => {
              onStep({ name: 'newCodes' });
            }}
          >
            {t('newCodes')}
          </Button>
        )}
      </div>
    </section>
  );
}

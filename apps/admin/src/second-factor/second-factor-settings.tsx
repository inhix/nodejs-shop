'use client';

import type { SecondFactorSetup } from '@shop/contracts';
import { Alert, AlertDescription, Badge, Button, FormField } from '@shop/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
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

/** Setting it up for the first time, before the staff pages open. */
interface FirstSetUp {
  /** It is on already: nothing left but to go on. */
  readonly done: boolean;
  readonly next: string;
}

interface SettingsProps {
  readonly setUp?: FirstSetUp;
  /** Unused recovery codes; left out when the API could not say. */
  readonly codesLeft?: number;
}

/**
 * Setting up and changing one's own second factor (ADR 0037). One component for the whole flow:
 * confirming refreshes the page with `setUp.done` now true, and the recovery codes, which exist
 * only in this component's state, must survive that. Needs JavaScript, unlike the sign-in forms.
 */
export function SecondFactorSettings({ setUp, codesLeft }: SettingsProps) {
  const t = useTranslations('SecondFactor');
  const router = useRouter();
  const [step, setStep] = useState<CurrentStep>({ name: 'overview' });
  const cancel = () => {
    setStep({ name: 'overview' });
  };
  const showCodes = (codes: readonly string[]) => {
    setStep({ name: 'codes', codes });
  };

  switch (step.name) {
    case 'overview':
      return setUp === undefined ? (
        <Overview codesLeft={codesLeft} onStep={setStep} />
      ) : (
        <SetUpOverview setUp={setUp} onStep={setStep} />
      );
    case 'password':
      return (
        <Step title={setUp === undefined ? t('overview.replace') : t('setUp.start')}>
          <p className="max-w-prose">{t('password.intro')}</p>
          <StepForm
            send={startSetup}
            lost="unavailable"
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
            lost="confirmLost"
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
            lost="newCodesLost"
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
          <RecoveryCodes
            codes={step.codes}
            onSaved={() => {
              if (setUp !== undefined) {
                router.replace(setUp.next);
                return;
              }
              cancel();
              // For the number left. Not before they are saved: they exist only on this page.
              router.refresh();
            }}
          />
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
  onStep: (step: CurrentStep) => void;
}

function SetUpOverview({ setUp, onStep }: OverviewProps & { setUp: FirstSetUp }) {
  const t = useTranslations('SecondFactor.setUp');
  if (setUp.done) {
    return (
      <section className="flex flex-col gap-4">
        <p>{t('done')}</p>
        <Link href={setUp.next} className="underline underline-offset-4">
          {t('continue')}
        </Link>
      </section>
    );
  }
  return (
    <section className="flex flex-col items-start gap-4">
      <p>{t('intro')}</p>
      <Button
        type="button"
        className="h-10 px-4"
        onClick={() => {
          onStep({ name: 'password' });
        }}
      >
        {t('start')}
      </Button>
    </section>
  );
}

function Overview({ codesLeft, onStep }: OverviewProps & { codesLeft: number | undefined }) {
  const t = useTranslations('SecondFactor.overview');
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold">{t('title')}</h2>
        <Badge variant="secondary">{t('on')}</Badge>
      </div>
      <p className="max-w-prose">{t('intro')}</p>
      {codesLeft === 0 ? (
        <Alert variant="destructive" role="note">
          <AlertDescription>{t('noCodesLeft')}</AlertDescription>
        </Alert>
      ) : (
        <p>{codesLeft === undefined ? t('codesUnknown') : t('codesLeft', { count: codesLeft })}</p>
      )}
      <p className="max-w-prose text-sm">{t('codesAdvice')}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          className="h-10 px-4"
          onClick={() => {
            onStep({ name: 'password' });
          }}
        >
          {t('replace')}
        </Button>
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
      </div>
    </section>
  );
}

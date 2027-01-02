'use client';

import type { SupportRequest } from '@shop/contracts';
import { keepingTyped } from '@shop/next-session/lost-answer';
import { Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { FormResult } from '../products/form-result';
import { changeRequest } from './request-actions';
import { stepsFor } from './request-state';
import type { RequestState } from './request-state';

const change = keepingTyped(changeRequest, (): RequestState => ({ problem: 'unavailable' }));

interface RequestStepsProps {
  request: Pick<SupportRequest, 'id' | 'version' | 'status' | 'assignee'>;
  userId: string | undefined;
}

/** The buttons for what can be done with a request now. */
export function RequestSteps({ request, userId }: RequestStepsProps) {
  const t = useTranslations('Request');
  const [{ problem }, run, pending] = useActionState(change, {});
  return (
    <form action={run} className="flex flex-col gap-3">
      <FormResult
        state={{}}
        problem={problem === undefined ? undefined : t(`problems.${problem}`)}
      />
      <input type="hidden" name="id" value={request.id} />
      <input type="hidden" name="version" value={request.version} />
      <div className="flex flex-wrap gap-3">
        {stepsFor(request, userId).map(({ key, status }, index) => (
          <Button
            key={key}
            type="submit"
            name="status"
            value={status}
            variant={index === 0 ? 'default' : 'outline'}
            className="h-10 px-4"
            disabled={pending}
          >
            {t(`steps.${key}`)}
          </Button>
        ))}
      </div>
    </form>
  );
}

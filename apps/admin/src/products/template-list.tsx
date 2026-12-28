'use client';

import type { DetailsTemplate } from '@shop/contracts';
import { Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState, useState } from 'react';

import { keepingTyped } from '../staff/lost-answer';
import { FormResult } from './form-result';
import { PanelBox } from './panel-box';
import { deleteTemplate } from './template-actions';
import { TemplateForm } from './template-form';
import type { TemplateState } from './template-state';

const PANELS = ['edit', 'delete'] as const;

/** The form that is open: one at a time, so the fields' names stay unique on the page. */
type Open = { readonly panel: (typeof PANELS)[number]; readonly id: string } | 'add' | null;

/** The templates for product details, and the forms to change them (#719). */
export function TemplateList({ templates }: { templates: readonly DetailsTemplate[] }) {
  const t = useTranslations('Templates');
  const [open, setOpen] = useState<Open>(null);
  return (
    <div className="flex flex-col gap-2 text-sm">
      {templates.length === 0 ? (
        <p>{t('none')}</p>
      ) : (
        <ul className="flex flex-col divide-y border-y border-t-foreground">
          {templates.map((template) => {
            const panel = open !== null && open !== 'add' && open.id === template.id && open.panel;
            return (
              <li key={template.id} className="flex flex-col gap-3 py-3">
                <div className="min-w-0 break-words">
                  <div className="font-medium">{template.name}</div>
                  <div className="text-muted-foreground">
                    {template.fields.map(({ uk }) => uk).join(', ')}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {PANELS.map((option) => (
                    <Button
                      key={option}
                      type="button"
                      variant="outline"
                      aria-expanded={panel === option}
                      aria-label={t(`${option}Named`, { name: template.name })}
                      onClick={() => {
                        setOpen(panel === option ? null : { panel: option, id: template.id });
                      }}
                    >
                      {t(option)}
                    </Button>
                  ))}
                </div>
                {panel !== false && (
                  <PanelBox>
                    {panel === 'edit' ? (
                      <TemplateForm template={template} />
                    ) : (
                      <TemplateDelete template={template} />
                    )}
                  </PanelBox>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <Button
        type="button"
        variant="outline"
        className="mt-2 h-10 self-start px-4"
        aria-expanded={open === 'add'}
        onClick={() => {
          setOpen(open === 'add' ? null : 'add');
        }}
      >
        {t('add')}
      </Button>
      {open === 'add' && (
        <PanelBox>
          {/* A new form for the next one after each that is added. */}
          <TemplateForm key={templates.length} />
        </PanelBox>
      )}
    </div>
  );
}

const remove = keepingTyped<TemplateState>(deleteTemplate, () => ({ problem: 'unavailable' }));

/** The question before a template is deleted. When it is, its row goes with this form. */
function TemplateDelete({ template }: { template: DetailsTemplate }) {
  const t = useTranslations('Templates');
  const [{ problem }, run, pending] = useActionState(remove, {});
  return (
    <form action={run} className="flex flex-col gap-3">
      <input type="hidden" name="id" value={template.id} />
      <input type="hidden" name="version" value={template.version} />
      <p>{t('deleteQuestion', { name: template.name })}</p>
      <FormResult state={{}} problem={problem && t(`problems.${problem}`)} />
      <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
        {pending ? t('working') : t('deleteConfirm')}
      </Button>
    </form>
  );
}

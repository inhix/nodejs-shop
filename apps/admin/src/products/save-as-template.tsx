'use client';

import type { LocalizedText } from '@shop/contracts';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  Input,
  Label,
} from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { answerOr } from '@shop/next-session/lost-answer';
import { saveTemplate } from './template-actions';
import { fieldsText } from './template-state';
import type { TemplateState } from './template-state';

interface SaveAsTemplateProps {
  /** The names of the rows in the form now, saved or not. */
  readFields: () => LocalizedText[];
  onSaved: (name: string) => void;
}

/** Makes a template of the product's own fields, without their values (#719). */
export function SaveAsTemplate({ readFields, onSaved }: SaveAsTemplateProps) {
  const t = useTranslations('Templates');
  const [fields, setFields] = useState<readonly LocalizedText[]>();
  const [name, setName] = useState('');
  const [state, setState] = useState<TemplateState>({});
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (busy || fields === undefined) return;
    setBusy(true);
    const form = new FormData();
    form.set('name', name);
    form.set('fields', fieldsText(fields));
    const answer = await answerOr(
      () => saveTemplate({}, form),
      (): TemplateState => ({ problem: 'unavailable' }),
    );
    setBusy(false);
    setState(answer);
    if (answer.saved !== true) return;
    setFields(undefined);
    setName('');
    onSaved(name.trim());
  };

  return (
    <Dialog
      open={fields !== undefined}
      onOpenChange={(open) => {
        setState({});
        setFields(open ? readFields() : undefined);
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="outline" className="h-10 px-4">
          {t('make.open')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={t('make.close')} className="sm:max-w-lg">
        <DialogTitle>{t('make.title')}</DialogTitle>
        <DialogDescription>
          {fields?.length === 0 ? t('make.empty') : t('make.about')}
        </DialogDescription>
        {fields !== undefined && fields.length > 0 && (
          <>
            <ul className="list-disc pl-5">
              {fields.map(({ uk }) => (
                <li key={uk} className="break-words">
                  {uk}
                </li>
              ))}
            </ul>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="template-name">{t('name')}</Label>
              <Input
                id="template-name"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                }}
                // The product's form is around this dialog for React: Enter must not save it.
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  void save();
                }}
                maxLength={100}
                autoComplete="off"
                aria-describedby="template-name-hint"
              />
              <p id="template-name-hint" className="text-muted-foreground">
                {t('nameHint')}
              </p>
            </div>
            <p aria-live="polite" className="text-destructive empty:hidden">
              {state.problem !== undefined && t(`problems.${state.problem}`)}
            </p>
            <Button
              type="button"
              className="h-10 justify-self-start px-4"
              onClick={() => void save()}
            >
              {busy ? t('working') : t('save')}
            </Button>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

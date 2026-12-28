'use client';

import type { DetailsTemplate } from '@shop/contracts';
import { Button, Label } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { CopyDetails } from './copy-details';
import { fieldsIn, withFields, withValues } from './details-fill';
import type { DetailValues, Filled } from './details-fill';
import { SaveAsTemplate } from './save-as-template';

interface DetailsToolsProps {
  productId: string;
  templates: readonly DetailsTemplate[];
  /** The details as the form has them now. */
  read: () => DetailValues;
  onFill: (values: DetailValues) => void;
}

interface Done {
  readonly text: string;
  /** What was in the form before, for «Повернути, як було». */
  readonly before?: DetailValues;
}

/** Ways to start a product's details (#719). They only fill the form: staff save it themselves. */
export function DetailsTools({ productId, templates, read, onFill }: DetailsToolsProps) {
  const t = useTranslations('Templates');
  const [chosen, setChosen] = useState('');
  const [done, setDone] = useState<Done>();
  const template = templates.find(({ id }) => id === chosen);

  const fill = (work: (now: DetailValues) => Filled, say: (filled: Filled) => string) => {
    const before = read();
    const filled = work(before);
    onFill(filled.values);
    const left = filled.left > 0 ? ` ${t('left', { count: filled.left })}` : '';
    setDone({ text: say(filled) + left, before });
  };
  const added = (filled: Filled) => t('added', { count: filled.added });

  return (
    <div className="flex flex-col gap-3 border-l-2 pl-4">
      {templates.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="details-template">{t('template')}</Label>
          <div className="flex gap-2">
            {/* Without a name: it is not one of the product's fields. */}
            <select
              id="details-template"
              value={template?.id ?? ''}
              onChange={(event) => {
                setChosen(event.target.value);
              }}
              className="h-10 min-w-0 flex-1 border border-input bg-background px-2 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm"
            >
              <option value="">{t('choose')}</option>
              {templates.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
            <Button
              type="button"
              variant="outline"
              className="h-10 px-4"
              disabled={template === undefined}
              onClick={() => {
                if (template !== undefined) fill((now) => withFields(now, template.fields), added);
              }}
            >
              {t('addFields')}
            </Button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <CopyDetails
          productId={productId}
          onCopy={(from, mode, name) => {
            if (mode === 'fields') fill((now) => withFields(now, fieldsIn(from)), added);
            else
              fill(
                (now) => withValues(now, from),
                () => t('copied', { name }),
              );
          }}
        />
        <SaveAsTemplate
          readFields={() => fieldsIn(read())}
          onSaved={(name) => {
            setDone({ text: t('made', { name }) });
          }}
        />
      </div>
      <div aria-live="polite" className="text-sm empty:hidden">
        {done !== undefined && <p className="break-words">{done.text}</p>}
      </div>
      {done?.before !== undefined && (
        <Button
          type="button"
          variant="outline"
          className="h-10 self-start px-4"
          onClick={() => {
            if (done.before !== undefined) onFill(done.before);
            setDone({ text: t('undone') });
          }}
        >
          {t('undo')}
        </Button>
      )}
    </div>
  );
}

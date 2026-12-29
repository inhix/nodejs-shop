'use client';

import { PRODUCT_STATUSES } from '@shop/contracts';
import type { BulkProductPreviewItem, BulkProductResult } from '@shop/contracts';
import { Alert, AlertDescription, Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode, SubmitEvent } from 'react';

import { categoryOptions } from '../categories/category-options';
import type { CategoryOption } from '../categories/category-tree';
import { answerOr } from '@shop/next-session/lost-answer';
import { SelectField } from '../staff/select-field';
import { useFirstInvalid } from '../staff/use-first-invalid';
import { previewBulk, saveBulk } from './bulk-actions';
import type { BulkProblem } from './bulk-actions';
import {
  BULK_FIELDS,
  changeIn,
  editsOf,
  PRICE_WAYS,
  requestsOf,
  SALE_WAYS,
  textIn,
  undoOf,
} from './bulk-edit';
import type { BulkSelection, ChangeMistake } from './bulk-edit';
import { BulkPreview } from './bulk-preview';
import { BulkResult } from './bulk-result';

interface BulkChangeProps {
  selection: BulkSelection;
  categories: readonly CategoryOption[];
  /** Back to the list, with nothing chosen. */
  onClose: () => void;
}

interface Saved {
  readonly items: readonly BulkProductPreviewItem[];
  readonly results: readonly BulkProductResult[];
  /** These are the old values, put back. */
  readonly undone: boolean;
}

/** What to change, a look at the result, and what was saved. */
export function BulkChange({ selection, categories, onClose }: BulkChangeProps) {
  const t = useTranslations('BulkProducts');
  const [items, setItems] = useState<readonly BulkProductPreviewItem[]>();
  const [saved, setSaved] = useState<Saved>();
  const [problem, setProblem] = useState<
    BulkProblem | 'unknownResult' | 'notSaved' | 'restNotSaved'
  >();
  const [busy, setBusy] = useState(false);

  const preview = async (form: FormData): Promise<ChangeMistake | undefined> => {
    const change = changeIn(form);
    setProblem(undefined);
    setItems(undefined);
    if (typeof change === 'string') return change;
    setBusy(true);
    const answer = await answerOr(
      () => previewBulk({ products: selection, change }),
      () => 'unavailable' as const,
    );
    setBusy(false);
    if (typeof answer === 'string') setProblem(answer);
    else setItems(answer);
    return undefined;
  };

  const save = async (shown: readonly BulkProductPreviewItem[], undone: boolean) => {
    const edits = undone ? undoOf(shown, saved?.results ?? []) : editsOf(shown);
    setBusy(true);
    setProblem(undefined);
    const results: BulkProductResult[] = [];
    let ended: 'notSaved' | null | undefined;
    for (const request of requestsOf(edits)) {
      const answer = await answerOr(
        () => saveBulk(request),
        () => null,
      );
      if (answer === null || answer === 'notSaved') {
        ended = answer;
        break;
      }
      results.push(...answer);
    }
    setBusy(false);
    if (ended === null) setProblem('unknownResult');
    else if (ended !== undefined) setProblem(results.length > 0 ? 'restNotSaved' : 'notSaved');
    // Also when a later part failed: what was saved can still be taken back.
    if (results.length > 0) setSaved({ items: shown, results, undone });
  };

  const said = problem !== undefined && (
    <Alert variant="destructive">
      <AlertDescription>{t(`problems.${problem}`)}</AlertDescription>
    </Alert>
  );
  const back = (
    <Button variant="outline" className="h-10 self-start px-4" onClick={onClose} disabled={busy}>
      {t('back')}
    </Button>
  );
  if (saved !== undefined) {
    return (
      <div className="flex max-w-3xl flex-col gap-4">
        <StepHeading key={String(saved.undone)}>
          {t(saved.undone ? 'undoneTitle' : 'savedTitle')}
        </StepHeading>
        <BulkResult {...saved} />
        {said}
        {!saved.undone && saved.results.some(({ outcome }) => outcome === 'changed') && (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">{t('undoAbout')}</p>
            <Button
              variant="outline"
              className="h-10 self-start px-4"
              disabled={busy}
              onClick={() => void save(saved.items, true)}
            >
              {busy ? t('working') : t('undo')}
            </Button>
          </div>
        )}
        {back}
      </div>
    );
  }
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <StepHeading>
        {'ids' in selection ? t('changeTitle', { count: selection.ids.length }) : t('changeAll')}
      </StepHeading>
      <ChangeForm
        categories={categories}
        busy={busy}
        onPreview={preview}
        onEdit={() => {
          setItems(undefined);
          setProblem(undefined);
        }}
      />
      {said}
      {items !== undefined && (
        <section aria-labelledby="bulk-preview" className="flex flex-col gap-4">
          <StepHeading id="bulk-preview" level={3}>
            {t('previewTitle')}
          </StepHeading>
          <BulkPreview
            items={items}
            categories={categories}
            busy={busy}
            onSave={(shown) => void save(shown, false)}
          />
        </section>
      )}
      {back}
    </div>
  );
}

interface ChangeFormProps {
  categories: readonly CategoryOption[];
  busy: boolean;
  onPreview: (form: FormData) => Promise<ChangeMistake | undefined>;
  /** Something was changed in the form: what is shown below is no longer what it asks for. */
  onEdit: () => void;
}

function ChangeForm({ categories, busy, onPreview, onEdit }: ChangeFormProps) {
  const t = useTranslations('BulkProducts');
  const tStatus = useTranslations('ProductStatus');
  const [shape, setShape] = useState({ field: 'status', way: 'percentUp' });
  const [answer, setAnswer] = useState<{ errors?: { mistake: ChangeMistake } }>({});
  const form = useFirstInvalid(answer, busy);
  const mistake = answer.errors?.mistake;
  const onSale = shape.field === 'sale';
  const priced = onSale || shape.field === 'price' || shape.field === 'samplePrice';
  const day = (name: 'startsOn' | 'endsOn') => {
    const wrong =
      name === 'startsOn'
        ? mistake === 'startsOn'
        : mistake === 'endsOn' || mistake === 'endsBefore' || mistake === 'dayOver';
    return {
      name,
      label: t(name),
      type: 'date',
      error: wrong && mistake !== undefined ? t(`mistakes.${mistake}`) : undefined,
    };
  };
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    void onPreview(new FormData(event.currentTarget)).then((found) => {
      setAnswer(found === undefined ? {} : { errors: { mistake: found } });
    });
  };
  return (
    <form
      ref={form}
      noValidate
      onSubmit={submit}
      onChange={({ currentTarget }) => {
        const typed = new FormData(currentTarget);
        const field = textIn(typed, 'field');
        // The other price has its own list of ways, which starts from the top.
        const way = field === shape.field ? textIn(typed, 'way') || shape.way : firstWay(field);
        setShape({ field, way });
        setAnswer({});
        onEdit();
      }}
    >
      <fieldset disabled={busy} className="flex max-w-md flex-col gap-4">
        <SelectField
          name="field"
          label={t('field')}
          value="status"
          options={BULK_FIELDS.map((field) => ({ value: field, label: t(`fields.${field}`) }))}
        />
        {shape.field === 'status' && (
          <SelectField
            name="status"
            label={t('newStatus')}
            value="active"
            options={PRODUCT_STATUSES.map((status) => ({ value: status, label: tStatus(status) }))}
          />
        )}
        {shape.field === 'category' && (
          <SelectField
            name="categoryId"
            label={t('newCategory')}
            value=""
            error={mistake === 'category' ? t('mistakes.category') : undefined}
            options={[{ value: '', label: t('chooseCategory') }, ...categoryOptions(categories)]}
          />
        )}
        {priced && (
          <SelectField
            key={shape.field}
            name="way"
            label={t('way')}
            value={firstWay(shape.field)}
            options={[
              ...(onSale ? SALE_WAYS : PRICE_WAYS).map((way) => ({
                value: way,
                label: t(`ways.${way}`),
              })),
              ...(shape.field === 'samplePrice'
                ? [{ value: 'remove', label: t('ways.remove') }]
                : []),
              ...(onSale ? [{ value: 'remove', label: t('ways.endSale') }] : []),
            ]}
          />
        )}
        {priced && shape.way !== 'remove' && (
          <FormField
            name="number"
            label={shape.way.startsWith('percent') ? t('percent') : t('hryvnias')}
            inputMode="decimal"
            autoComplete="off"
            hint={shape.way === 'fixed' ? t('fixedHint') : t('roundedHint')}
            error={
              mistake === 'number' || mistake === 'tenKopiykas'
                ? t(`mistakes.${mistake}`)
                : undefined
            }
          />
        )}
        {onSale && shape.way !== 'remove' && (
          <>
            <div className="grid items-start gap-4 sm:grid-cols-2">
              <FormField {...day('startsOn')} />
              <FormField {...day('endsOn')} />
            </div>
            <p className="text-sm text-muted-foreground">{t('saleHint')}</p>
          </>
        )}
        <Button type="submit" className="h-10 self-start px-4">
          {busy ? t('working') : t('preview')}
        </Button>
      </fieldset>
    </form>
  );
}

/** The way a list of ways starts with. */
const firstWay = (field: string) => (field === 'sale' ? 'percentDown' : 'percentUp');

interface StepHeadingProps {
  id?: string;
  level?: 2 | 3;
  children: ReactNode;
}

/** Takes the focus when its step appears: the button that led here is gone or far above. */
function StepHeading({ id, level = 2, children }: StepHeadingProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <Heading
      id={id}
      ref={heading}
      tabIndex={-1}
      className={`font-semibold outline-none ${level === 2 ? 'text-xl' : 'text-lg'}`}
    >
      {children}
    </Heading>
  );
}

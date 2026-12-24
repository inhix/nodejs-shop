import { uuidInputSchema, versionSchema } from '@shop/contracts';
import { z } from 'zod';

/** What a form changes and the version the page showed. */
export const targetSchema = z.object({
  id: uuidInputSchema,
  version: z.coerce.number().pipe(versionSchema),
});

/** Each issue's field and message; `at` gets the issue's path as `variants.0.sku`. */
export function errorsOf<Field extends string, Problem extends string>(
  issues: readonly z.core.$ZodIssue[],
  at: (path: string) => readonly [Field, Problem],
): Partial<Record<Field, Problem>> {
  const errors: Partial<Record<Field, Problem>> = {};
  for (const { path } of issues) {
    const [field, problem] = at(path.join('.'));
    errors[field] = problem;
  }
  return errors;
}

/** What was typed in the form's fields, trimmed. */
export function typedIn<Field extends string>(
  form: FormData,
  fields: readonly Field[],
): Record<Field, string> {
  const text = (name: Field): string => {
    const value = form.get(name);
    // A form sends line breaks as CRLF. Cut above every field's limit, so too long is refused.
    return typeof value === 'string' ? value.replaceAll('\r\n', '\n').trim().slice(0, 40_000) : '';
  };
  return Object.fromEntries(fields.map((name) => [name, text(name)])) as Record<Field, string>;
}

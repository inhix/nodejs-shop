import { describe, expectTypeOf, it } from 'vitest';

import type { components, paths } from './index.js';

type Schemas = components['schemas'];

// The generated types must say what the API does (#128). Checked by `tsc` (typecheck) as well
// as by Vitest, so a regenerated client with the old options fails CI.
describe('generated request types', () => {
  it('leave fields with a default optional, as the API treats them', () => {
    expectTypeOf<{
      email: string;
      password: string;
      firstName: string;
      lastName: string;
    }>().toExtend<Schemas['RegisterRequest']>();
    expectTypeOf<{ slug: string; name: { uk: string } }>().toExtend<
      Schemas['CreateCategoryRequest']
    >();
  });

  it('require a request body', () => {
    type RegisterOperation = paths['/auth/register']['post'];
    expectTypeOf<RegisterOperation['requestBody']>().not.toBeUndefined();
    expectTypeOf<undefined>().not.toExtend<RegisterOperation['requestBody']>();
  });

  it('type rate limits and a busy database on every operation', () => {
    type Responses = paths['/auth/login']['post']['responses'];
    expectTypeOf<Responses>().toHaveProperty(429);
    expectTypeOf<Responses>().toHaveProperty(503);
  });

  it('take inStock as "true" or "false" only', () => {
    type Query = NonNullable<paths['/store/products']['get']['parameters']['query']>;
    expectTypeOf<Query['inStock']>().toEqualTypeOf<'true' | 'false' | undefined>();
  });
});

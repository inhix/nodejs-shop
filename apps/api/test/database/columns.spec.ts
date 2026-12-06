import { describe, expect, it } from 'vitest';

import { snapshotOf, widgets } from '../support/schema.js';

// What drizzle-kit would put in a migration for a table built from the conventions.
describe('column conventions', () => {
  const table = snapshotOf({ widgets }).tables['public.widgets'];

  it('names columns in snake_case', () => {
    expect(Object.keys(table?.columns ?? {})).toEqual([
      'id',
      'name',
      'price_amount',
      'currency',
      'created_at',
      'updated_at',
      'deleted_at',
    ]);
  });

  it('generates the primary key with uuidv7()', () => {
    expect(table?.columns.id).toMatchObject({
      type: 'uuid',
      primaryKey: true,
      default: 'uuidv7()',
    });
  });

  it('stores money as a non-negative integer with a UAH currency by default', () => {
    expect(table?.columns.price_amount).toMatchObject({ type: 'integer', notNull: true });
    expect(table?.columns.currency).toMatchObject({
      type: 'char(3)',
      notNull: true,
      default: "'UAH'",
    });
    expect(table?.checkConstraints.widgets_price_amount_non_negative?.value).toBe(
      '"widgets"."price_amount" >= 0',
    );
  });

  it('adds required timestamps and a nullable deleted_at', () => {
    for (const column of ['created_at', 'updated_at']) {
      expect(table?.columns[column]).toMatchObject({
        type: 'timestamp with time zone',
        notNull: true,
        default: 'now()',
      });
    }
    expect(table?.columns.deleted_at).toMatchObject({
      type: 'timestamp with time zone',
      notNull: false,
    });
  });
});

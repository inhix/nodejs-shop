import { describe, expect, it } from 'vitest';

import { WHOLE_ROW } from './whole-row';

describe('WHOLE_ROW', () => {
  // Looks like it does nothing; without it every click in Safari opens the table's last row (#449).
  it('keeps the transform that holds the links inside a table row in Safari', () => {
    expect(WHOLE_ROW.row).toContain('[transform:translate(0)]');
  });
});

import { describe, expect, it } from 'vitest';

import { followQuery } from './search-field';

describe('followQuery', () => {
  it('shows the search of the page the customer came to', () => {
    const field = { text: 'льон', query: 'льон', typed: false };
    expect(followQuery(field, 'шовк')).toEqual({ text: 'шовк', query: 'шовк', typed: false });
    expect(followQuery(field, '')).toEqual({ text: '', query: '', typed: false });
  });

  it('keeps what is typed while the previous search loads (#432, Q11)', () => {
    const field = { text: 'тканина біла', query: '', typed: true };
    expect(followQuery(field, 'тканина')).toEqual({ ...field, query: 'тканина' });
  });
});

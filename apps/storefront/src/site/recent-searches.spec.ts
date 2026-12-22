import { describe, expect, it } from 'vitest';

import { addRecent, readRecent, RECENT_KEY, removeRecent, writeRecent } from './recent-searches';

function memoryStorage(initial?: string) {
  const values = new Map<string, string>(initial === undefined ? [] : [[RECENT_KEY, initial]]);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    values,
  };
}

describe('addRecent', () => {
  it('puts the search first and keeps the last five', () => {
    expect(addRecent(['a', 'b', 'c', 'd', 'e'], 'f')).toEqual(['f', 'a', 'b', 'c', 'd']);
  });

  it('moves a repeated search to the top once, whatever its case, in the new spelling', () => {
    expect(addRecent(['льон', 'віскоза'], 'Віскоза')).toEqual(['Віскоза', 'льон']);
  });

  it('trims the search and ignores an empty one', () => {
    expect(addRecent(['льон'], '  фліс ')).toEqual(['фліс', 'льон']);
    expect(addRecent(['льон'], '   ')).toEqual(['льон']);
  });
});

describe('removeRecent', () => {
  it('removes the search whatever its case and keeps the order', () => {
    expect(removeRecent(['фліс', 'ЛЬОН', 'віскоза'], 'льон')).toEqual(['фліс', 'віскоза']);
  });
});

describe('readRecent', () => {
  it('reads the saved list', () => {
    expect(readRecent(memoryStorage('["льон","фліс"]'))).toEqual(['льон', 'фліс']);
  });

  it.each([
    ['nothing saved', undefined],
    ['broken JSON', '["льон"'],
    ['not a list', '{"q":"льон"}'],
  ])('gives an empty list for %s', (_, value) => {
    expect(readRecent(memoryStorage(value))).toEqual([]);
  });

  it('drops entries that are not searches and keeps at most five', () => {
    const long = 'x'.repeat(101);
    expect(
      readRecent(memoryStorage(JSON.stringify([1, '', long, 'a', 'b', 'c', 'd', 'e', 'f']))),
    ).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('gives an empty list without storage or when reading throws', () => {
    expect(readRecent(undefined)).toEqual([]);
    expect(
      readRecent({
        getItem: () => {
          throw new Error('SecurityError');
        },
      }),
    ).toEqual([]);
  });
});

describe('writeRecent', () => {
  it('saves the list as JSON', () => {
    const storage = memoryStorage();
    writeRecent(storage, ['льон']);
    expect(storage.values.get(RECENT_KEY)).toBe('["льон"]');
  });

  it('carries on when the storage is full or disabled', () => {
    expect(() => {
      writeRecent(
        {
          setItem: () => {
            throw new Error('QuotaExceededError');
          },
        },
        ['льон'],
      );
    }).not.toThrow();
    expect(() => {
      writeRecent(undefined, ['льон']);
    }).not.toThrow();
  });
});

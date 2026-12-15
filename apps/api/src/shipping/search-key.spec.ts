import { describe, expect, it } from 'vitest';

import { searchKey } from './search-key.js';

describe('searchKey (#241, decision 6)', () => {
  it('lower-cases Ukrainian names', () => {
    expect(searchKey('Київ')).toBe('київ');
    expect(searchKey('ҐАЛАГАНИ Їжакевичі Єнакієве')).toBe('ґалагани їжакевичі єнакієве');
  });

  it.each(['Кам’янське', 'Камʼянське', 'Кам`янське', 'Кам‘янське', "Кам'янське"])(
    'writes every apostrophe the same way: %s',
    (name) => {
      expect(searchKey(name)).toBe("кам'янське");
    },
  );

  it('trims and collapses spaces', () => {
    expect(searchKey('  1   Київ,  Пирогівський шлях ')).toBe('1 київ, пирогівський шлях');
  });
});

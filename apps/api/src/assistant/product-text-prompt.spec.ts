import { describe, expect, it } from 'vitest';

import { productTextShape, productTextTask } from './product-text-prompt.js';

const NAME = { name: 'Льон м’який', colors: [] };

describe('what Claude gets for a product text', () => {
  it('names what the form says, in the words customers see', () => {
    const task = productTextTask({
      action: 'write',
      product: {
        name: 'Льон м’який',
        category: 'Тканини',
        composition: [
          { fibre: 'linen', percent: 70 },
          { fibre: 'cotton', percent: 30 },
        ],
        widthCm: 150,
        densityGsm: 180,
        pattern: 'plain',
        colors: ['синій', 'молочний'],
      },
      hint: 'добре для суконь',
    });
    expect(task.split('\n')).toEqual([
      'Task: write',
      'Name: Льон м’який',
      'Category: Тканини',
      'Composition: 70% льон, 30% бавовна',
      'Width: 150 см',
      'Density: 180 г/м²',
      'Pattern: Однотонна',
      'Colours: синій, молочний',
      'Staff want to say: добре для суконь',
    ]);
  });

  it('leaves out what is empty', () => {
    expect(productTextTask({ action: 'write', product: NAME })).toBe(
      'Task: write\nName: Льон м’який',
    );
  });

  it('asks for a name only when translating, and for a description only when there is one', () => {
    const description = 'Опис.';
    const fits = (shape: ReturnType<typeof productTextShape>, value: object) =>
      shape.safeParse(value).success;
    const improve = productTextShape({ action: 'improve', product: NAME, description });
    expect(fits(improve, { description })).toBe(true);
    expect(fits(improve, {})).toBe(false);
    expect(fits(improve, { description, name: 'Linen' })).toBe(false);
    const both = productTextShape({ action: 'translate', product: NAME, description });
    expect(fits(both, { name: 'Linen' })).toBe(false);
    expect(fits(both, { name: 'Linen', description })).toBe(true);
    const nameOnly = productTextShape({ action: 'translate', product: NAME });
    expect(fits(nameOnly, { name: 'Linen' })).toBe(true);
    expect(fits(nameOnly, { name: 'Linen', description })).toBe(false);
  });
});

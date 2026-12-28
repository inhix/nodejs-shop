import { describe, expect, it } from 'vitest';

import { productTextShape, productTextTask, withImagesOf } from './product-text-prompt.js';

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

  it('says which language to translate into, English unless asked', () => {
    const translate = { action: 'translate', product: NAME } as const;
    expect(productTextTask(translate)).toContain('\nInto: English\n');
    expect(productTextTask({ ...translate, into: 'ru' })).toContain('\nInto: Russian\n');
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

describe('withImagesOf (#636)', () => {
  const image = (n: number) =>
    `![Льон ${String(n)}](texts/019b5e6a-1111-7222-8333-44445555666${String(n)}-1200x800.jpg)`;

  it('leaves a text that kept its images, even with other descriptions, as it is', () => {
    const translated = `Linen\n\n${image(1).replace('Льон', 'Linen')}`;
    expect(withImagesOf(`Льон\n\n${image(1)}`, translated)).toBe(translated);
    expect(withImagesOf(undefined, 'Льон')).toBe('Льон');
  });

  it('puts the images the model dropped at the end', () => {
    expect(withImagesOf(`${image(1)}\n\nЛьон\n\n${image(2)}`, `Льон\n\n${image(2)}`)).toBe(
      `Льон\n\n${image(2)}\n\n${image(1)}`,
    );
  });
});

import { saveHomePageRequestSchema, saveTextPageRequestSchema } from '@shop/contracts';
import type { HomeText } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import messages from '../../messages/uk.json';
import { fieldsOf, groupsOf, namesOf, textsFrom, valuesOf } from './page-fields';
import { refusedFields } from './page-form-state';

const fact = { title: 'Факт', text: 'пояснення', short: 'Факт', shortText: 'коротко' };
const step = { title: 'Крок', text: 'пояснення' };
const HOME: HomeText = {
  label: 'Тканини',
  title: 'Льон',
  intro: 'Вступ',
  description: 'Опис',
  facts: { cut: fact, sample: fact, delivery: fact },
  print: { title: 'Друк', text: 'Скоро', steps: { file: step, fabric: step, length: step } },
};

describe('the fields of a page (#734)', () => {
  it('hold every text of the front page, and give it back the same', () => {
    const texts = { uk: HOME, ru: { ...HOME, title: 'Лён' } };
    const values = valuesOf('home', { texts, printing: true });
    expect(values).toMatchObject({ titleUk: 'Льон', titleEn: '', titleRu: 'Лён' });
    expect(textsFrom('home', values)).toEqual(texts);
    const request = { version: 1, texts: textsFrom('home', values), printing: true };
    expect(saveHomePageRequestSchema.safeParse(request).success).toBe(true);
  });

  it('have a label each, in groups with a heading', () => {
    for (const page of ['home', 'offer'] as const) {
      for (const { name } of fieldsOf(page)) expect(messages.Pages.fields).toHaveProperty(name);
    }
    for (const { key } of groupsOf('home')) expect(messages.Pages.groups).toHaveProperty(key);
    expect(namesOf('offer')).toEqual([
      'titleUk',
      'titleEn',
      'titleRu',
      'textUk',
      'textEn',
      'textRu',
    ]);
  });

  it('say which text was refused and why; a translation is whole or not there', () => {
    const typed = {
      titleUk: 'а'.repeat(121),
      textUk: 'Пишіть {{sellerFax}}',
      titleEn: 'Offer',
      textEn: '',
      titleRu: '',
      textRu: '',
    };
    const { error } = saveTextPageRequestSchema.safeParse({
      version: 1,
      texts: textsFrom('offer', typed),
    });
    expect(refusedFields('offer', error?.issues ?? [], typed)).toEqual({
      titleUk: { problem: 'too_long', max: 120 },
      textUk: { problem: 'placeholder' },
      textEn: { problem: 'required' },
    });
  });

  it('say that the front page takes no details of the seller', () => {
    const typed = { titleUk: 'Телефон {{sellerPhone}}', introUk: 'Вступ' };
    const { error } = saveHomePageRequestSchema.safeParse({
      version: 1,
      printing: true,
      texts: textsFrom('home', typed),
    });
    const refused = refusedFields('home', error?.issues ?? [], typed);
    expect(refused).toMatchObject({ titleUk: { problem: 'braces' } });
    expect(refused).not.toHaveProperty('introUk');
  });
});

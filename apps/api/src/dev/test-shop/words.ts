import type { ColorFamily, LocalizedText, Pattern } from '@shop/contracts';

import type { DesignArt } from './draw.js';

/** A text in all three languages. */
export type Texts = Required<LocalizedText>;

export const t = (uk: string, en: string, ru: string): Texts => ({ uk, en, ru });

export interface Colour {
  /** As in the variant's attributes, which have one language. */
  readonly name: string;
  readonly families: readonly ColorFamily[];
  readonly hex: string;
}

export const COLOURS: readonly Colour[] = [
  { name: 'білий', families: ['white'], hex: '#f7f5f0' },
  { name: 'молочний', families: ['white', 'beige'], hex: '#f1e8d8' },
  { name: 'пісочний', families: ['beige'], hex: '#d8c3a0' },
  { name: 'кавовий', families: ['beige'], hex: '#8a6a50' },
  { name: 'лимонний', families: ['yellow'], hex: '#f0d95c' },
  { name: 'гірчичний', families: ['yellow'], hex: '#c9982b' },
  { name: 'теракотовий', families: ['orange', 'red'], hex: '#b9573a' },
  { name: 'абрикосовий', families: ['orange'], hex: '#eda66f' },
  { name: 'червоний', families: ['red'], hex: '#b3202c' },
  { name: 'бордовий', families: ['red'], hex: '#6b1a2a' },
  { name: 'пудровий', families: ['pink'], hex: '#e3bdb7' },
  { name: 'малиновий', families: ['pink', 'red'], hex: '#b52a5e' },
  { name: 'лавандовий', families: ['purple'], hex: '#b2a2cf' },
  { name: 'сливовий', families: ['purple'], hex: '#5b2f52' },
  { name: 'темно-синій', families: ['blue'], hex: '#22304f' },
  { name: 'волошковий', families: ['blue'], hex: '#4668b8' },
  { name: 'блакитний', families: ['light_blue'], hex: '#a9cbe3' },
  { name: 'м’ятний', families: ['green', 'light_blue'], hex: '#a9d5c3' },
  { name: 'оливковий', families: ['green'], hex: '#6f7143' },
  { name: 'смарагдовий', families: ['green'], hex: '#17614c' },
  { name: 'світло-сірий', families: ['grey'], hex: '#c6c7c8' },
  { name: 'графітовий', families: ['grey'], hex: '#4a4d52' },
  { name: 'чорний', families: ['black'], hex: '#1c1b1d' },
];

export interface Design {
  readonly pattern: Pattern;
  readonly art: DesignArt;
  /** After the fabric's name: "Сатин у вузьку смужку". */
  readonly name: Texts;
  /** For fabrics whose name is feminine in Ukrainian or in Russian; the same when left out. */
  readonly feminine?: { readonly uk: string; readonly ru: string };
  readonly about: Texts;
}

export const DESIGNS: readonly Design[] = [
  {
    pattern: 'plain',
    art: 'plain',
    name: t('однотонний', 'in a plain colour', 'однотонный'),
    feminine: { uk: 'однотонна', ru: 'однотонная' },
    about: t(
      'Рівний колір без малюнка легко поєднати з іншими тканинами.',
      'An even colour without a pattern is easy to combine with other fabrics.',
      'Ровный цвет без рисунка легко сочетать с другими тканями.',
    ),
  },
  {
    pattern: 'stripes',
    art: 'narrow-stripes',
    name: t('у вузьку смужку', 'with narrow stripes', 'в узкую полоску'),
    about: t(
      'Смужка завширшки 3 мм іде вздовж тканини, тож виріб здається вищим.',
      'The 3 mm stripes run along the fabric and make a garment look taller.',
      'Полоска шириной 3 мм идёт вдоль ткани и зрительно вытягивает изделие.',
    ),
  },
  {
    pattern: 'stripes',
    art: 'wide-stripes',
    name: t('у широку смужку', 'with wide stripes', 'в широкую полоску'),
    about: t(
      'Смуги по 2 см однакової ширини. Під час крою зручно рівняти деталі за ними.',
      'Even stripes of 2 cm, which also help to line up the pieces when cutting.',
      'Полосы по 2 см одинаковой ширины. При раскрое по ним удобно ровнять детали.',
    ),
  },
  {
    pattern: 'check',
    art: 'small-check',
    name: t('у дрібну клітинку', 'with a small check', 'в мелкую клетку'),
    about: t(
      'Клітинка 5 мм виглядає спокійно й не потребує точного підбору малюнка на швах.',
      'The 5 mm check looks calm and does not have to match exactly at the seams.',
      'Клетка 5 мм выглядит спокойно и не требует точного подбора рисунка на швах.',
    ),
  },
  {
    pattern: 'check',
    art: 'large-check',
    name: t('у велику клітинку', 'with a large check', 'в крупную клетку'),
    about: t(
      'Велика клітинка 8 × 8 см. Щоб малюнок збігся на швах, беріть на 20 см більше.',
      'A large 8 × 8 cm check. Take 20 cm more to match the pattern at the seams.',
      'Крупная клетка 8 × 8 см. Чтобы рисунок совпал на швах, берите на 20 см больше.',
    ),
  },
  {
    pattern: 'dots',
    art: 'small-dots',
    name: t('у дрібний горошок', 'with small dots', 'в мелкий горошек'),
    about: t(
      'Горошок діаметром 3 мм рівномірно вкриває всю тканину.',
      'Dots of 3 mm are spread evenly over the fabric.',
      'Горошек диаметром 3 мм равномерно покрывает всю ткань.',
    ),
  },
  {
    pattern: 'dots',
    art: 'large-dots',
    name: t('у великий горошок', 'with large dots', 'в крупный горошек'),
    about: t(
      'Горох діаметром 2 см помітний здалеку й личить простим фасонам.',
      'The 2 cm dots are seen from afar and suit simple shapes.',
      'Горох диаметром 2 см заметен издалека и подходит простым фасонам.',
    ),
  },
  {
    pattern: 'floral',
    art: 'wild-flowers',
    name: t('із польовими квітами', 'with wild flowers', 'с полевыми цветами'),
    about: t(
      'Ромашки, волошки й маки розкидані в різні боки, тому кроїти можна в будь-якому напрямку.',
      'Daisies, cornflowers and poppies point in all directions, so you can cut either way.',
      'Ромашки, васильки и маки разбросаны в разные стороны, поэтому кроить можно в любом направлении.',
    ),
  },
  {
    pattern: 'floral',
    art: 'roses',
    name: t('із трояндами', 'with roses', 'с розами'),
    about: t(
      'Троянди до 6 см завбільшки зібрані в невеликі букети.',
      'Roses of up to 6 cm, gathered in small bunches.',
      'Розы размером до 6 см собраны в небольшие букеты.',
    ),
  },
  {
    pattern: 'floral',
    art: 'lavender',
    name: t('з лавандою', 'with lavender', 'с лавандой'),
    about: t(
      'Гілочки лаванди спрямовані в один бік: зважайте на це, коли розкладаєте викрійку.',
      'The sprigs of lavender point one way: keep that in mind when you lay out the pattern.',
      'Веточки лаванды направлены в одну сторону: учитывайте это при раскладке выкройки.',
    ),
  },
  {
    pattern: 'floral',
    art: 'eucalyptus',
    name: t('із гілочками евкаліпта', 'with eucalyptus branches', 'с веточками эвкалипта'),
    about: t(
      'Тонкі гілочки з округлим листям, намальовані аквареллю.',
      'Thin branches with round leaves, painted in watercolour.',
      'Тонкие веточки с округлыми листьями, нарисованные акварелью.',
    ),
  },
  {
    pattern: 'print',
    art: 'geometric',
    name: t('із геометричним візерунком', 'with a geometric pattern', 'с геометрическим узором'),
    about: t(
      'Трикутники й ромби складаються в сітку, яка повторюється кожні 16 см.',
      'Triangles and diamonds form a grid that repeats every 16 cm.',
      'Треугольники и ромбы складываются в сетку, которая повторяется каждые 16 см.',
    ),
  },
  {
    pattern: 'print',
    art: 'birds',
    name: t('із птахами', 'with birds', 'с птицами'),
    about: t(
      'Ластівки в польоті, кожна близько 4 см.',
      'Swallows in flight, about 4 cm each.',
      'Ласточки в полёте, каждая около 4 см.',
    ),
  },
  {
    pattern: 'print',
    art: 'foxes',
    name: t('із лисичками', 'with little foxes', 'с лисичками'),
    about: t(
      'Веселі лисички серед ялинок. Малюнок часто обирають для дитячих речей.',
      'Cheerful foxes among fir trees, often chosen for children’s things.',
      'Весёлые лисички среди ёлочек. Рисунок часто выбирают для детских вещей.',
    ),
  },
  {
    pattern: 'print',
    art: 'watercolour',
    name: t('з акварельними плямами', 'with watercolour spots', 'с акварельными пятнами'),
    about: t(
      'Плями м’яко переходять одна в одну, тож однакових ділянок на тканині майже немає.',
      'The spots flow into each other, so hardly any two places on the fabric are the same.',
      'Пятна мягко переходят одно в другое, поэтому одинаковых участков на ткани почти нет.',
    ),
  },
];

/** Names of the models of goods sold by the piece. */
export const MODELS: readonly Texts[] = [
  t('Світанок', 'Dawn', 'Рассвет'),
  t('Затишок', 'Comfort', 'Уют'),
  t('Роса', 'Dew', 'Роса'),
  t('Туман', 'Mist', 'Туман'),
  t('Полонина', 'Meadow', 'Полонина'),
  t('Лаванда', 'Lavender', 'Лаванда'),
  t('Вечір', 'Evening', 'Вечер'),
  t('Криниця', 'Spring', 'Родник'),
  t('Марципан', 'Marzipan', 'Марципан'),
  t('Дюна', 'Dune', 'Дюна'),
  t('Горобина', 'Rowan', 'Рябина'),
  t('Сніговиця', 'Snowfall', 'Метель'),
  t('Каштан', 'Chestnut', 'Каштан'),
  t('Веселка', 'Rainbow', 'Радуга'),
  t('Барвінок', 'Periwinkle', 'Барвинок'),
  t('Соната', 'Sonata', 'Соната'),
];

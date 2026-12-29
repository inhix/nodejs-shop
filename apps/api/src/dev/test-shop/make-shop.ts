import type {
  CreateCategoryRequest,
  CreateProductRequest,
  Locale,
  LocalizedText,
  VariantInput,
  VariantSaleInput,
} from '@shop/contracts';

import { CATEGORIES } from './categories.js';
import type { TestCategory } from './categories.js';
import type { Picture } from './draw.js';
import { FABRICS } from './fabrics.js';
import type { FabricKind } from './fabrics.js';
import { GOODS } from './goods.js';
import type { GoodsKind } from './goods.js';
import { COLOURS, DESIGNS, MODELS, t } from './words.js';
import type { Colour, Design, Texts } from './words.js';

export interface TestShopCategory {
  readonly parent: string | null;
  readonly request: Omit<CreateCategoryRequest, 'parentId'> & { readonly slug: string };
  readonly picture: Picture;
}

export interface TestShopPhoto {
  /** The variant it shows; `null`: every one. */
  readonly sku: string | null;
  readonly alt: LocalizedText;
  readonly picture: Picture;
}

export interface TestShopProduct {
  /** The slug of its category. */
  readonly category: string;
  readonly request: Omit<CreateProductRequest, 'categoryId'>;
  /** What is available of each variant, in its order: pieces, or 10 cm steps of fabric. */
  readonly stock: readonly number[];
  /** In their order; every twelfth product has none. */
  readonly photos: readonly TestShopPhoto[];
}

export interface TestShop {
  /** Each after the one above it. */
  readonly categories: readonly TestShopCategory[];
  /** In the order to create them: the last is the newest. */
  readonly products: readonly TestShopProduct[];
}

/** Numbers that look random and are the same in every run (mulberry32). */
class Dice {
  constructor(private state: number) {}

  /** From 0 up to, not including, 1. */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  }

  between(low: number, high: number): number {
    return low + Math.floor(this.next() * (high - low + 1));
  }

  shuffled<T>(items: readonly T[]): T[] {
    return items
      .map((item) => ({ item, at: this.next() }))
      .sort((a, b) => a.at - b.at)
      .map(({ item }) => item);
  }

  pick<T>(items: readonly T[]): T {
    const item = items[this.between(0, items.length - 1)];
    if (item === undefined) throw new Error('Nothing to pick from');
    return item;
  }
}

/** One thing to sell, without what differs from product to product: a fabric's design, a model. */
type Idea =
  | { readonly fabric: FabricKind; readonly design: Design }
  | { readonly goods: GoodsKind; readonly model: Texts };

const inAll = (make: (locale: Locale) => string): Texts => t(make('uk'), make('en'), make('ru'));

function ideasOf(category: string): Idea[] {
  return [
    ...FABRICS.filter((fabric) => fabric.category === category).flatMap((fabric) =>
      DESIGNS.filter(({ pattern }) => fabric.patterns.includes(pattern)).map((design) => ({
        fabric,
        design,
      })),
    ),
    ...GOODS.filter((goods) => goods.category === category).flatMap((goods) =>
      MODELS.map((model) => ({ goods, model })),
    ),
  ];
}

function nameOf(idea: Idea): Texts {
  if ('goods' in idea)
    return t(
      `${idea.goods.name.uk} «${idea.model.uk}»`,
      `${idea.goods.name.en} “${idea.model.en}”`,
      `${idea.goods.name.ru} «${idea.model.ru}»`,
    );
  const { fabric, design } = idea;
  const designIn = (locale: 'uk' | 'ru') =>
    fabric.feminine?.includes(locale) === true && design.feminine !== undefined
      ? design.feminine[locale]
      : design.name[locale];
  return t(
    `${fabric.name.uk} ${designIn('uk')}`,
    `${fabric.name.en} ${design.name.en}`,
    `${fabric.name.ru} ${designIn('ru')}`,
  );
}

/**
 * What tells an idea's second and later products from its first: for fabrics the name of a
 * collection, "Кулір у вузьку смужку «Роса»", and a number when those run out.
 */
function nameAgain(idea: Idea, round: number): Texts {
  if (round === 1) return t('', '', '');
  const model = 'fabric' in idea ? MODELS[round - 2] : undefined;
  return model === undefined
    ? inAll(() => ` № ${String(round)}`)
    : t(` «${model.uk}»`, ` “${model.en}”`, ` «${model.ru}»`);
}

const FOR_WHAT = t('Для чого підходить', 'What it is good for', 'Для чего подходит');
const GOOD_TO_KNOW = t('Варто знати', 'Good to know', 'Стоит знать');
const NOTES: readonly Texts[] = [
  t(
    'Відрізаємо одним шматком. Якщо потрібно більше, ніж є в наявності, напишіть нам.',
    'We cut your length in one piece. If you need more than is in stock, write to us.',
    'Отрезаем одним куском. Если нужно больше, чем есть в наличии, напишите нам.',
  ),
  t(
    'Колір на екрані може трохи відрізнятися. Щоб не помилитися, **замовте зразок**.',
    'The colour on your screen may differ slightly. To be sure, **order a sample**.',
    'Цвет на экране может немного отличаться. Чтобы не ошибиться, **закажите образец**.',
  ),
  t(
    'Додайте 5–10% до розрахованої довжини: тканина може сісти після першого прання.',
    'Add 5–10% to the length you worked out: the fabric may shrink in the first wash.',
    'Добавьте 5–10% к рассчитанной длине: ткань может сесть после первой стирки.',
  ),
];

const SHRINKAGE = t('Усадка', 'Shrinkage', 'Усадка');
const WEAVE = t('Плетіння', 'Weave', 'Переплетение');
const COUNTRY = t('Країна виробництва', 'Made in', 'Страна производства');
const COUNTRIES: readonly Texts[] = [
  t('Україна', 'Ukraine', 'Украина'),
  t('Туреччина', 'Turkey', 'Турция'),
  t('Італія', 'Italy', 'Италия'),
  t('Польща', 'Poland', 'Польша'),
];

/** Which languages a product has: every tenth only Ukrainian, every tenth no Russian yet. */
function translated(index: number): (text: Texts) => LocalizedText {
  if (index % 10 === 3) return ({ uk }) => ({ uk });
  if (index % 10 === 6) return ({ uk, en }) => ({ uk, en });
  return (text) => text;
}

/** `days` after `day`, both as in "2026-12-29". */
function daysAfter(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * Every ninth product has a sale: most are on now, some are planned, and some end today, so that a
 * day later they are over (a sale that is over already cannot be entered).
 */
function saleDays(index: number, today: string): Omit<VariantSaleInput, 'price'> | null {
  if (index % 9 !== 2) return null;
  const turn = Math.floor(index / 9) % 6;
  if (turn === 4) return { startsOn: daysAfter(today, 7), endsOn: daysAfter(today, 21) };
  if (turn === 5) return { startsOn: daysAfter(today, -10), endsOn: today };
  return { startsOn: daysAfter(today, -3), endsOn: daysAfter(today, 30) };
}

/** Hryvnias to kopiykas, `percent` of them, in whole hryvnias. */
const uah = (hryvnias: number, percent = 100) => ({
  amount: Math.max(1, Math.round((hryvnias * percent) / 100)) * 100,
  currency: 'UAH' as const,
});

/** From 0 for black to 255 for white, as the eye sees it. */
function lightness(hex: string): number {
  const part = (from: number) => Number.parseInt(hex.slice(from, from + 2), 16);
  return 0.299 * part(1) + 0.587 * part(3) + 0.114 * part(5);
}

/** The colour of a pattern on its ground: of another family, and much lighter or darker. */
function inkFor(ground: Colour, dice: Dice): Colour {
  return dice.pick(
    COLOURS.filter(
      ({ families, hex }) =>
        !families.some((family) => ground.families.includes(family)) &&
        Math.abs(lightness(hex) - lightness(ground.hex)) > 70,
    ),
  );
}

/** A print has two colours, its ground and its pattern; anything else keeps its own. */
function familiesOf(colour: Colour, ink: Colour | null) {
  const [own, other] = [colour.families[0], ink?.families[0]];
  return own === undefined || other === undefined ? [...colour.families] : [own, other];
}

/** The most photos a product has: a shop rarely takes one of every colour. */
const MAX_PHOTOS = 4;

function fabricProduct(
  { fabric, design }: Extract<Idea, { fabric: FabricKind }>,
  name: Texts,
  skuOf: (variant: number) => string,
  sale: Omit<VariantSaleInput, 'price'> | null,
  dice: Dice,
) {
  const width = dice.pick(fabric.widths);
  const density =
    dice.between(Math.ceil(fabric.density[0] / 5), Math.floor(fabric.density[1] / 5)) * 5;
  const price = dice.between(...fabric.price);
  const discount = dice.pick([10, 15, 20, 30]);
  const colours = dice
    .shuffled(COLOURS)
    .slice(0, dice.between(1, 6))
    .map((colour) => ({ colour, ink: design.pattern === 'plain' ? null : inkFor(colour, dice) }));
  const note = dice.pick(NOTES);
  const shrinkage = dice.pick(['до 2%', 'до 3%', 'до 5%']);
  return {
    description: inAll((locale) =>
      [
        fabric.about[locale],
        design.about[locale],
        `## ${FOR_WHAT[locale]}`,
        fabric.uses.map((use) => `- ${use[locale]}`).join('\n'),
        `## ${GOOD_TO_KNOW[locale]}`,
        note[locale],
      ].join('\n\n'),
    ),
    seoTitle: t(
      `${name.uk}: купити тканину на метр`,
      `${name.en}: buy fabric by the metre`,
      `${name.ru}: купить ткань на метр`,
    ),
    seoDescription: t(
      `${name.uk}: ширина ${String(width)} см, щільність ${String(density)} г/м². Для чого: ${fabric.uses[0].uk}. Відріз від 0,5 м.`,
      `${name.en}: ${String(width)} cm wide, ${String(density)} g/m². Good for ${fabric.uses[0].en}. Cuts from 0.5 m.`,
      `${name.ru}: ширина ${String(width)} см, плотность ${String(density)} г/м². Для чего: ${fabric.uses[0].ru}. Отрез от 0,5 м.`,
    ),
    details: {
      composition: fabric.composition.map((part) => ({ ...part })),
      widthCm: width,
      densityGsm: density,
      pattern: design.pattern,
      care: fabric.care,
      extra: [
        { label: WEAVE, value: fabric.weave },
        { label: SHRINKAGE, value: t(shrinkage, shrinkage.replace('до', 'up to'), shrinkage) },
        { label: COUNTRY, value: dice.pick(COUNTRIES) },
      ],
    },
    // Fabric is mostly sampled; the rest shows a page without the button.
    samplePrice: dice.next() < 0.8 ? uah(25) : null,
    variants: colours.map(({ colour, ink }, index): VariantInput => ({
      measure: 'length',
      sku: skuOf(index + 1),
      pricePerMetre: uah(price),
      sale: sale && { ...sale, price: uah(price, 100 - discount) },
      minQuantity: 5,
      quantityStep: 1,
      attributes: { color: colour.name },
      colorFamilies: familiesOf(colour, ink),
      swatchHex: colour.hex,
    })),
    pictures: colours.slice(0, MAX_PHOTOS).map(({ colour, ink }) => ({
      colour: colour.name,
      picture: {
        kind: 'fabric' as const,
        art: design.art,
        ground: colour.hex,
        ink: ink?.hex ?? colour.hex,
      },
    })),
  };
}

function goodsProduct(
  { goods }: Extract<Idea, { goods: GoodsKind }>,
  name: Texts,
  skuOf: (variant: number) => string,
  sale: Omit<VariantSaleInput, 'price'> | null,
  dice: Dice,
) {
  const percent = dice.between(100, 133);
  const discount = dice.pick([10, 15, 20, 30]);
  const { art, coloured } = goods;
  const colours: (Colour | null)[] =
    coloured === true ? dice.shuffled(COLOURS).slice(0, dice.between(1, 4)) : [null];
  const sizes = goods.sizes.map(([size]) => size).join(', ');
  return {
    description: goods.about,
    seoTitle: t(`${name.uk}: купити онлайн`, `${name.en}: buy online`, `${name.ru}: купить онлайн`),
    seoDescription: t(
      `${name.uk} у розмірах: ${sizes}. Ціни, кольори й наявність на сайті. Доставка по Україні.`,
      `${name.en} in several sizes. See prices, colours and stock online. Delivery across Ukraine.`,
      `${name.ru} в разных размерах. Цены, цвета и наличие на сайте. Доставка по Украине.`,
    ),
    details: {
      composition: goods.composition?.map((part) => ({ ...part })) ?? null,
      widthCm: null,
      densityGsm: null,
      pattern: null,
      care: goods.care,
      extra: [{ label: COUNTRY, value: dice.pick(COUNTRIES) }],
    },
    samplePrice: null,
    variants: colours
      .flatMap((colour) => goods.sizes.map(([size, price]) => ({ colour, size, price })))
      .map(({ colour, size, price }, index): VariantInput => ({
        measure: 'piece',
        sku: skuOf(index + 1),
        price: uah(price, percent),
        sale: sale && { ...sale, price: uah((price * percent) / 100, 100 - discount) },
        attributes: { ...(colour && { color: colour.name }), size },
        colorFamilies: colour === null ? [] : [...colour.families],
        swatchHex: colour?.hex ?? null,
      })),
    pictures: colours.slice(0, MAX_PHOTOS).map((colour) => ({
      colour: colour?.name ?? null,
      picture: {
        kind: 'goods' as const,
        art,
        colour: colour?.hex ?? (coloured === true ? '#d8c3a0' : coloured),
      },
    })),
  };
}

/** Every eighth product is sold out; of every sixth other one, the first variant is. */
function stockOf(index: number, variants: readonly VariantInput[], dice: Dice): number[] {
  if (index % 8 === 5) return variants.map(() => 0);
  return variants.map((variant, at) => {
    if (at === 0 && variants.length > 1 && index % 6 === 1) return 0;
    return variant.measure === 'length' ? dice.between(50, 900) : dice.between(1, 60);
  });
}

/** Every 25th is still a draft, every 100th is archived. */
function statusOf(index: number): CreateProductRequest['status'] {
  if (index % 100 === 50) return 'archived';
  return index % 25 === 7 ? 'draft' : 'active';
}

/** One name as long as people write them, to see where it does not fit. */
const LONG_NAME_AT = 11;
const LONG_NAME_END = t(
  ' для тих, хто шиє вдома: перевірена якість, стійкі кольори та зручний відріз від половини метра',
  ' for people who sew at home: proven quality, lasting colours and convenient cuts from half a metre',
  ' для тех, кто шьёт дома: проверенное качество, стойкие цвета и удобный отрез от половины метра',
);

/** A category shows what is in it, or in the first one below it. */
function pictureOf(category: TestCategory, index: number): Picture {
  const below = CATEGORIES.find(({ parent }) => parent === category.slug);
  if (below !== undefined) return pictureOf(below, index + 7);
  const colour = COLOURS[(index * 5) % COLOURS.length]?.hex ?? '#d8c3a0';
  const goods = GOODS.find((kind) => kind.category === category.slug);
  if (goods !== undefined)
    return {
      kind: 'goods',
      art: goods.art,
      colour: goods.coloured === true ? colour : goods.coloured,
    };
  const patterns = FABRICS.find((kind) => kind.category === category.slug)?.patterns ?? [];
  const designs = DESIGNS.filter(({ pattern }) => patterns.includes(pattern));
  const art = designs[index % designs.length]?.art ?? 'plain';
  const ink = lightness(colour) > 128 ? '#22304f' : '#f7f5f0';
  return { kind: 'fabric', art, ground: colour, ink };
}

function categoryRequests(): TestShopCategory[] {
  return CATEGORIES.map((category, index) => ({
    parent: category.parent ?? null,
    picture: pictureOf(category, index),
    request: {
      slug: category.slug,
      name: category.name,
      description: inAll((locale) =>
        [category.about[locale], `## ${GOOD_TO_KNOW[locale]}`, category.tip[locale]].join('\n\n'),
      ),
      seoTitle: t(
        `${category.name.uk}: купити в інтернет-магазині`,
        `${category.name.en}: buy online`,
        `${category.name.ru}: купить в интернет-магазине`,
      ),
      seoDescription: category.seo,
      sortOrder: index,
    },
  }));
}

/** Which category each product goes to: one to each first, then by their weights. */
function categoryOfEach(count: number, dice: Dice): string[] {
  const leaves = CATEGORIES.filter(
    (category): category is TestCategory & { weight: number } => category.weight !== undefined,
  );
  const tickets = leaves.flatMap(({ slug, weight }) => Array<string>(weight).fill(slug));
  return Array.from({ length: count }, (_, index) => leaves[index]?.slug ?? dice.pick(tickets));
}

/**
 * A made-up shop for tests by hand (#781): the same for the same `count` and `today`. `today` is
 * the day in Kyiv; sales are planned around it.
 */
export function makeShop({ count, today }: { count: number; today: string }): TestShop {
  const dice = new Dice(781);
  const ideas = new Map<string, { list: Idea[]; used: number }>();
  const products = categoryOfEach(count, dice).map((category, index): TestShopProduct => {
    const known = ideas.get(category) ?? { list: dice.shuffled(ideasOf(category)), used: 0 };
    ideas.set(category, known);
    const idea = known.list[known.used % known.list.length];
    if (idea === undefined) throw new Error(`Nothing to sell in ${category}`);
    // When a category runs out of ideas, they come again under another name.
    const round = Math.floor(known.used / known.list.length) + 1;
    known.used += 1;

    const base = nameOf(idea);
    const again = nameAgain(idea, round);
    const ownName = inAll((locale) => base[locale] + again[locale]);
    const name =
      index === LONG_NAME_AT ? inAll((locale) => ownName[locale] + LONG_NAME_END[locale]) : ownName;
    const skuOf = (variant: number) =>
      `TS-${String(index + 1).padStart(5, '0')}-${String(variant)}`;
    const sale = saleDays(index, today);
    const { pictures, ...made } =
      'fabric' in idea
        ? fabricProduct(idea, ownName, skuOf, sale, dice)
        : goodsProduct(idea, ownName, skuOf, sale, dice);
    const inLanguages = translated(index);
    return {
      category,
      request: {
        ...made,
        name: inLanguages(name),
        description: inLanguages(made.description),
        seoTitle: inLanguages(made.seoTitle),
        seoDescription: inLanguages(made.seoDescription),
        status: statusOf(index),
      },
      stock: stockOf(index, made.variants, dice),
      photos: (index % 12 === 9 ? [] : pictures).map(({ colour, picture }) => ({
        sku: made.variants.find(({ attributes }) => attributes.color === colour)?.sku ?? null,
        alt: inLanguages(
          t(ownName.uk + (colour === null ? '' : `, колір: ${colour}`), ownName.en, ownName.ru),
        ),
        picture,
      })),
    };
  });
  return { categories: categoryRequests(), products };
}

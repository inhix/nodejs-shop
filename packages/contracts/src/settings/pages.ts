import { z } from 'zod';

import { versionSchema } from '../catalog/admin-categories.js';
import { localeSchema, localizedTextInputSchema } from '../common/localized-text.js';
import { textImages } from '../common/text-images.js';
import { lineTextSchema, longTextSchema } from '../common/text.js';
import { OPTIONAL_LOCALES, optionalLocaleSchema } from './languages.js';

/**
 * The front page and the footer's pages as administrators edit them (#734, ADR 0053). Until the
 * first save the shop shows its start texts, which the storefront has.
 */
export const TEXT_PAGES = ['delivery-payment', 'returns', 'contacts', 'offer', 'privacy'] as const;
export const EDITED_PAGES = ['home', ...TEXT_PAGES] as const;

export type TextPage = (typeof TEXT_PAGES)[number];
export type EditedPage = (typeof EDITED_PAGES)[number];

const textPageSchema = z.enum(TEXT_PAGES).meta({ id: 'TextPage' });
const editedPageSchema = z.enum(EDITED_PAGES).meta({ id: 'EditedPage' });

/** The seller's details a text may name, as `{{sellerName}}`: the shop fills them in. */
export const PAGE_PLACEHOLDERS = [
  'sellerName',
  'sellerTaxId',
  'sellerAddress',
  'sellerPhone',
  'sellerEmail',
  'sellerHours',
  'shopUrl',
] as const;

export type PagePlaceholder = (typeof PAGE_PLACEHOLDERS)[number];

const PLACEHOLDER = new RegExp(`\\{\\{(?:${PAGE_PLACEHOLDERS.join('|')})\\}\\}`, 'g');

/** Whether customers would see the braces of a placeholder. */
export function hasBraces(text: string): boolean {
  return /\{\{|\}\}/.test(text);
}

/** Why a page's text cannot be saved: customers would see the braces, or a missing photo. */
export function pageTextProblem(text: string): 'image' | 'placeholder' | undefined {
  if (textImages(text).length > 0) return 'image';
  return hasBraces(text.replace(PLACEHOLDER, '')) ? 'placeholder' : undefined;
}

type LineSchema = (max: number) => z.ZodType<string, string>;

const stored: LineSchema = () => z.string();
/** The front page fills in no details of the seller: customers would see the braces. */
const typed: LineSchema = (max) =>
  lineTextSchema(max).refine((text) => !hasBraces(text), 'No details of the seller here.');

function homeText(line: LineSchema) {
  const fact = z.strictObject({
    title: line(60),
    text: line(120),
    /** The same on a phone, where three stand side by side. */
    short: line(20),
    shortText: line(40),
  });
  const step = z.strictObject({ title: line(60), text: line(200) });
  return z.strictObject({
    label: line(80),
    title: line(120),
    intro: line(300),
    /** For search engines. */
    description: line(500),
    facts: z.strictObject({ cut: fact, sample: fact, delivery: fact }),
    print: z.strictObject({
      title: line(60),
      text: line(300),
      steps: z.strictObject({ file: step, fabric: step, length: step }),
    }),
  });
}

/** The front page's texts in one language. What is not here, e.g. buttons, is in the code. */
export const homeTextSchema = homeText(stored).meta({ id: 'HomeText' });
const homeTextInputSchema = homeText(typed).meta({ id: 'HomeTextInput' });

/** A page's title and its formatted text (ADR 0044) in one language. */
export const pageTextSchema = z
  .strictObject({ title: z.string(), text: z.string() })
  .meta({ id: 'PageText' });

const pageTextInputSchema = z
  .strictObject({
    title: lineTextSchema(120).refine(
      (title) => pageTextProblem(title) !== 'placeholder',
      'No such detail of the seller.',
    ),
    text: longTextSchema(30_000)
      .refine((text) => pageTextProblem(text) !== 'image', 'No images on these pages.')
      .refine((text) => pageTextProblem(text) !== 'placeholder', 'No such detail of the seller.'),
  })
  .meta({ id: 'PageTextInput' });

export type HomeText = z.infer<typeof homeTextSchema>;
export type PageText = z.infer<typeof pageTextSchema>;

/** Ukrainian always; a translation is there as a whole or not at all. */
function inLanguages<T extends z.ZodType>(text: T) {
  return z.strictObject({ uk: text, en: text.optional(), ru: text.optional() });
}

export const homeContentSchema = z.strictObject({
  texts: inLanguages(homeTextSchema),
  /** Whether the part about printing is shown. */
  printing: z.boolean(),
});
export const pageContentSchema = z.strictObject({ texts: inLanguages(pageTextSchema) });

export type HomeContent = z.infer<typeof homeContentSchema>;
export type PageContent = z.infer<typeof pageContentSchema>;

const edited = {
  version: versionSchema,
  /** `null` while the shop shows its start texts. */
  savedAt: z.iso.datetime().nullable(),
  /** Translations from before the Ukrainian text changed. */
  outdated: z.array(optionalLocaleSchema),
};

export const adminHomePageSchema = z
  .object({ ...edited, ...homeContentSchema.shape })
  .meta({ id: 'AdminHomePage' });
export const adminTextPageSchema = z
  .object({ ...edited, ...pageContentSchema.shape })
  .meta({ id: 'AdminTextPage' });

export type AdminHomePage = z.infer<typeof adminHomePageSchema>;
export type AdminTextPage = z.infer<typeof adminTextPageSchema>;

const saving = {
  version: versionSchema,
  /** Translations somebody checked: they fit the Ukrainian text as they are. */
  checked: z.array(optionalLocaleSchema).max(OPTIONAL_LOCALES.length).default([]),
};

export const saveHomePageRequestSchema = z
  .strictObject({ ...saving, texts: inLanguages(homeTextInputSchema), printing: z.boolean() })
  .meta({ id: 'SaveHomePageRequest' });
export const saveTextPageRequestSchema = z
  .strictObject({ ...saving, texts: inLanguages(pageTextInputSchema) })
  .meta({ id: 'SaveTextPageRequest' });

export type SaveHomePageRequest = z.infer<typeof saveHomePageRequestSchema>;
export type SaveTextPageRequest = z.infer<typeof saveTextPageRequestSchema>;

export const textPageParamsSchema = z.strictObject({ page: textPageSchema });
export const editedPageParamsSchema = z.strictObject({ page: editedPageSchema });
export const pageVersionParamsSchema = z.strictObject({
  page: editedPageSchema,
  version: z
    .string()
    .regex(/^[1-9]\d{0,8}$/)
    .transform(Number)
    .pipe(versionSchema),
});

export type TextPageParams = z.infer<typeof textPageParamsSchema>;
export type EditedPageParams = z.infer<typeof editedPageParamsSchema>;
export type PageVersionParams = z.infer<typeof pageVersionParamsSchema>;

const pageVersionSchema = z.object({
  version: versionSchema,
  createdAt: z.iso.datetime(),
  /** `null` for the start texts, kept as they were before the first change. */
  authorName: z.string().nullable(),
});

/** The latest versions of a page, newest first; none before the first save. */
export const pageVersionListSchema = z
  .object({ items: z.array(pageVersionSchema) })
  .meta({ id: 'PageVersionList' });

/** One version to read: every text of it, by its place in the page, e.g. `facts.cut.title`. */
export const pageVersionDetailSchema = pageVersionSchema
  .extend({
    texts: z.array(z.object({ language: localeSchema, field: z.string(), text: z.string() })),
  })
  .meta({ id: 'PageVersionDetail' });

/** Brings an earlier version back, as a new one. `version` is the page's current one. */
export const restorePageRequestSchema = z
  .strictObject({ version: versionSchema, restore: versionSchema })
  .meta({ id: 'RestorePageRequest' });

export const restoredPageSchema = z.object({ version: versionSchema }).meta({ id: 'RestoredPage' });

export type PageVersionList = z.infer<typeof pageVersionListSchema>;
export type PageVersionDetail = z.infer<typeof pageVersionDetailSchema>;
export type RestorePageRequest = z.infer<typeof restorePageRequestSchema>;
export type RestoredPage = z.infer<typeof restoredPageSchema>;

/** How customers reach the shop. The seller's name, tax number and address are the server's. */
export const contactDetailsSchema = z
  .strictObject({
    /** E.164. */
    phone: z.string(),
    email: z.string(),
    hours: z.strictObject({
      uk: z.string(),
      en: z.string().optional(),
      ru: z.string().optional(),
    }),
  })
  .meta({ id: 'ContactDetails' });

export const adminContactDetailsSchema = z
  .object({ ...contactDetailsSchema.shape, version: versionSchema })
  .meta({ id: 'AdminContactDetails' });

export const saveContactDetailsRequestSchema = z
  .strictObject({
    version: versionSchema,
    /** As typed; stored as `+380…`. */
    phone: lineTextSchema(30),
    email: z.email().max(254),
    hours: localizedTextInputSchema,
  })
  .meta({ id: 'SaveContactDetailsRequest' });

export type ContactDetails = z.infer<typeof contactDetailsSchema>;
export type AdminContactDetails = z.infer<typeof adminContactDetailsSchema>;
export type SaveContactDetailsRequest = z.infer<typeof saveContactDetailsRequestSchema>;

const shown = {
  /** Ukrainian where there is no translation. */
  language: localeSchema,
  /** The languages the page has a text in. */
  languages: z.array(localeSchema),
};

/** What customers see, or `null`: the storefront shows its start texts. */
export const storeHomePageSchema = z
  .object({
    page: z.object({ ...shown, text: homeTextSchema, printing: z.boolean() }).nullable(),
  })
  .meta({ id: 'StoreHomePage' });
export const storeTextPageSchema = z
  .object({ page: z.object({ ...shown, text: pageTextSchema }).nullable() })
  .meta({ id: 'StoreTextPage' });
export const storeContactDetailsSchema = z
  .object({ details: contactDetailsSchema.nullable() })
  .meta({ id: 'StoreContactDetails' });

export type StoreHomePage = z.infer<typeof storeHomePageSchema>;
export type StoreTextPage = z.infer<typeof storeTextPageSchema>;
export type StoreContactDetails = z.infer<typeof storeContactDetailsSchema>;

/**
 * The texts the shop shows until somebody edits them, at `START_TEXTS_PATH` on the storefront: from
 * the repository or the shop's own files (ADR 0045). For the API, so not in its OpenAPI document.
 */
export const startTextsSchema = z.object({
  home: homeContentSchema,
  pages: z.record(textPageSchema, pageContentSchema),
  contactDetails: contactDetailsSchema,
});

export type StartTexts = z.infer<typeof startTextsSchema>;

export const START_TEXTS_PATH = '/api/start-texts';

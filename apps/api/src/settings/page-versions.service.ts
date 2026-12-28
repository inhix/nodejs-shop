import { Inject, Injectable } from '@nestjs/common';
import {
  DEFAULT_LOCALE,
  homeContentSchema,
  LOCALES,
  OPTIONAL_LOCALES,
  pageContentSchema,
} from '@shop/contracts';
import type {
  EditedPage,
  HomeContent,
  Locale,
  OptionalLocale,
  PageContent,
  PageVersionDetail,
  PageVersionList,
  StartTexts,
  TextPage,
} from '@shop/contracts';
import { and, desc, eq } from 'drizzle-orm';
import type { z } from 'zod';

import { notFound, sameValue, staleVersion } from '../catalog/editing.js';
import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { StaffNamesReader } from '../users/staff-names.reader.js';
import { settingsChanged } from './settings.events.js';
import { pageVersions } from './settings.schema.js';
import { StartTextsReader } from './start-texts.reader.js';

/** A page of one shape: what it holds and where its start texts are. */
export interface PageKind<C extends HomeContent | PageContent> {
  readonly page: EditedPage;
  readonly schema: z.ZodType<C>;
  readonly start: (texts: StartTexts) => C;
}

export const HOME_PAGE: PageKind<HomeContent> = {
  page: 'home',
  schema: homeContentSchema,
  start: ({ home }) => home,
};

export function textPage(page: TextPage): PageKind<PageContent> {
  return { page, schema: pageContentSchema, start: ({ pages }) => pages[page] };
}

export interface CurrentPage<C> {
  readonly content: C;
  readonly outdated: readonly OptionalLocale[];
  readonly version: number;
  /** Null while the shop shows its start texts. */
  readonly savedAt: Date | null;
}

export interface PageEdit<C> {
  readonly content: C;
  /** The version it was based on. */
  readonly version: number;
  readonly checked: readonly OptionalLocale[];
}

type NewVersion = Pick<
  typeof pageVersions.$inferInsert,
  'page' | 'version' | 'content' | 'outdated'
>;

const VERSIONS_SHOWN = 100;

/** The front page's and the footer's texts, each save a version of its own (#734, ADR 0053). */
@Injectable()
export class PageVersionsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(StartTextsReader) private readonly startTexts: StartTextsReader,
    @Inject(StaffNamesReader) private readonly staffNames: StaffNamesReader,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /** The latest saved version; undefined until somebody edits the page. */
  async saved<C extends HomeContent | PageContent>({
    page,
    schema,
  }: PageKind<C>): Promise<CurrentPage<C> | undefined> {
    const [row] = await this.db
      .select()
      .from(pageVersions)
      .where(eq(pageVersions.page, page))
      .orderBy(desc(pageVersions.version))
      .limit(1);
    if (row === undefined) return undefined;
    const { content, outdated, version, createdAt } = row;
    return { content: schema.parse(content), outdated, version, savedAt: createdAt };
  }

  async current<C extends HomeContent | PageContent>(kind: PageKind<C>): Promise<CurrentPage<C>> {
    const saved = await this.saved(kind);
    if (saved !== undefined) return saved;
    const content = kind.start(await this.startTexts.read());
    return { content, outdated: [], version: 1, savedAt: null };
  }

  async save<C extends HomeContent | PageContent>(
    kind: PageKind<C>,
    { content, version: seen, checked }: PageEdit<C>,
    context: AuditContext,
  ): Promise<CurrentPage<C>> {
    const before = await this.current(kind);
    if (before.version !== seen) throw staleVersion('page', before.version);
    const outdated = outdatedAfter(before, content, checked);
    if (sameValue(before.content, content) && sameValue(before.outdated, outdated)) return before;
    const { page } = kind;
    const version = seen + 1;
    const savedAt = await this.db.transaction(async (tx) => {
      if (before.savedAt === null) {
        // The shop's texts until now, to go back to. Two first saves at once both try.
        await tx
          .insert(pageVersions)
          .values({ page, version: before.version, content: before.content, outdated: [] })
          .onConflictDoNothing();
      }
      return this.add(tx, { page, version, content, outdated }, context, 'saved');
    });
    return { content, outdated, version, savedAt };
  }

  /** An earlier version again, as a new one, so that what customers saw in between stays known. */
  async restore(
    page: EditedPage,
    { version: seen, restore }: { version: number; restore: number },
    context: AuditContext,
  ): Promise<number> {
    const { content, outdated } = await this.stored(page, restore);
    const version = seen + 1;
    return this.db.transaction(async (tx) => {
      const [latest] = await tx
        .select({ version: pageVersions.version })
        .from(pageVersions)
        .where(eq(pageVersions.page, page))
        .orderBy(desc(pageVersions.version))
        .limit(1);
      if (latest?.version !== seen) throw staleVersion('page', latest?.version ?? 1);
      await this.add(tx, { page, version, content, outdated }, context, 'restored');
      return version;
    });
  }

  async list(page: EditedPage): Promise<PageVersionList> {
    const rows = await this.db
      .select({
        version: pageVersions.version,
        createdAt: pageVersions.createdAt,
        authorId: pageVersions.authorId,
      })
      .from(pageVersions)
      .where(eq(pageVersions.page, page))
      .orderBy(desc(pageVersions.version))
      .limit(VERSIONS_SHOWN);
    const names = await this.staffNames.namesOf(rows.flatMap(({ authorId }) => authorId ?? []));
    return {
      items: rows.map(({ version, createdAt, authorId }) => ({
        version,
        createdAt: createdAt.toISOString(),
        authorName: authorId === null ? null : (names.get(authorId) ?? null),
      })),
    };
  }

  async one(page: EditedPage, version: number): Promise<PageVersionDetail> {
    const { content, createdAt, authorId } = await this.stored(page, version);
    const names = await this.staffNames.namesOf(authorId === null ? [] : [authorId]);
    return {
      version,
      createdAt: createdAt.toISOString(),
      authorName: authorId === null ? null : (names.get(authorId) ?? null),
      texts: LOCALES.flatMap((language) =>
        fieldsOf(content.texts[language]).map(([field, text]) => ({ language, field, text })),
      ),
    };
  }

  private async stored(page: EditedPage, version: number) {
    const [row] = await this.db
      .select()
      .from(pageVersions)
      .where(and(eq(pageVersions.page, page), eq(pageVersions.version, version)));
    if (row === undefined) throw notFound('page version');
    // Postgres sorts the fields of an object; the schema puts them in the page's order again.
    const schema = page === 'home' ? homeContentSchema : pageContentSchema;
    return { ...row, content: schema.parse(row.content) };
  }

  /** The number is unique for a page: of two saves at once, the later one finds it taken. */
  private async add(
    tx: Transaction,
    values: NewVersion,
    context: AuditContext,
    what: 'saved' | 'restored',
  ): Promise<Date> {
    const [row] = await tx
      .insert(pageVersions)
      .values({ ...values, authorId: context.actorId })
      .onConflictDoNothing()
      .returning({ id: pageVersions.id, createdAt: pageVersions.createdAt });
    if (row === undefined) throw staleVersion('page', values.version);
    await this.audit.record(
      {
        action: `settings.page_${what}`,
        entityType: 'page_version',
        entityId: row.id,
        // The texts themselves are in the version.
        changes: {
          page: { from: null, to: values.page },
          version: { from: values.version - 1, to: values.version },
        },
      },
      context,
      tx,
    );
    await this.outbox.write(
      settingsChanged,
      { aggregateType: 'settings', aggregateId: row.id, payload: { key: 'page_texts' } },
      tx,
    );
    return row.createdAt;
  }
}

/** The translations that no longer follow the Ukrainian text, unless somebody checked them. */
function outdatedAfter<C extends HomeContent | PageContent>(
  before: CurrentPage<C>,
  content: C,
  checked: readonly OptionalLocale[],
): OptionalLocale[] {
  const changed = (locale: Locale) =>
    !sameValue(before.content.texts[locale], content.texts[locale]);
  const ukrainianChanged = changed(DEFAULT_LOCALE);
  return OPTIONAL_LOCALES.filter(
    (locale) =>
      content.texts[locale] !== undefined &&
      !checked.includes(locale) &&
      !changed(locale) &&
      (ukrainianChanged || before.outdated.includes(locale)),
  );
}

/** Every text in an object, by its path, e.g. `facts.cut.title`. */
function fieldsOf(value: unknown, path = ''): [field: string, text: string][] {
  if (typeof value === 'string') return [[path, value]];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([name, inner]) =>
    fieldsOf(inner, path === '' ? name : `${path}.${name}`),
  );
}

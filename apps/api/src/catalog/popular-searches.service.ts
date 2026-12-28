import { createHmac, hkdfSync } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { localeSchema, MAX_POPULAR_SEARCHES, MAX_SUGGESTED_SEARCHES } from '@shop/contracts';
import type {
  AdminHiddenSearch,
  AdminSearches,
  HideSearchRequest,
  Locale,
  StorePopularSearches,
} from '@shop/contracts';
import { desc, eq, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { clientKey } from '../http/rate-limit/client-key.js';
import { RATE_LIMITS } from '../http/rate-limit/policies.js';
import { RateLimiter, withinDeadline } from '../http/rate-limit/rate-limiter.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import type { RedisClient } from '../redis/redis.module.js';
import { hiddenSearches, searchCounts } from './catalog.schema.js';
import { notFound } from './editing.js';
import { escapeLike, everyWordInCatalog, wordsOf } from './search.js';
import { countableSearch, searchKey } from './search-text.js';

/** Injection token for the key visitor codes are made with. */
export const SEARCH_VISITOR_KEY = Symbol('SEARCH_VISITOR_KEY');

/** Its own key, derived from the one secret the API has, so neither reveals the other. */
export function searchVisitorKey(secretBase64: string): Buffer {
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(secretBase64, 'base64'), '', 'popular-searches', 32),
  );
}

/** A search is popular from this many, within this many days (#395, decision 6). */
export const POPULAR_FROM = 5;
export const POPULAR_DAYS = 30;

const DAY_SECONDS = 24 * 60 * 60;

/**
 * When a visitor's same search may count again: at the start of the day (UTC) that today's count
 * is no longer used, so one visitor is one of the `POPULAR_FROM`, not one a day (#425 N3).
 * Midnight and not 30 days from now: the expiry would tell the exact time of the search.
 */
function forgottenAt(): number {
  return (Math.floor(Date.now() / 1000 / DAY_SECONDS) + POPULAR_DAYS) * DAY_SECONDS;
}

/** How many popular searches staff see. */
const ADMIN_POPULAR = 50;

/** The database's day, in UTC: every instance then writes the same one. */
export const TODAY = sql`(now() AT TIME ZONE 'UTC')::date`;

const popularRowSchema = z.object({
  query: z.string(),
  locale: localeSchema,
  total: z.coerce.number().int(),
});

/**
 * Popular searches (ADR 0035): how often each text was searched per day, never by whom. Redis
 * remembers for 30 days that a visitor's search was counted, as a code that cannot be turned back.
 */
@Injectable()
export class PopularSearchesService {
  private readonly logger = new Logger(PopularSearchesService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(REDIS_CLIENT) private readonly redis: RedisClient,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(SEARCH_VISITOR_KEY) private readonly visitorKey: Buffer,
  ) {}

  /**
   * Counts a search that found something. Never throws, and callers do not wait for it: a search
   * must work without its count. Without Redis nothing is counted, as repeats cannot be told.
   */
  async count(search: { q: string; locale: Locale; ip: string }): Promise<void> {
    const query = countableSearch(search.q);
    if (query === null) return;
    const visitor = clientKey(search.ip);
    try {
      const key = `search-seen:${this.code([visitor, search.locale, query])}`;
      // Read first, so that a repeat does not use up the limit; store only within the limit, so
      // that one visitor cannot fill the Redis the job queues share (#425 N5).
      if ((await withinDeadline(this.redis.exists(key))) > 0) return;
      if (!(await this.withinHourlyLimit(visitor))) return;
      const first = await withinDeadline(
        this.redis.set(key, '1', {
          condition: 'NX',
          expiration: { type: 'EXAT', value: forgottenAt() },
        }),
      );
      // Counted by a request that came at the same moment.
      if (first === null) return;
      await this.db
        .insert(searchCounts)
        .values({ day: TODAY, locale: search.locale, query, searches: 1 })
        .onConflictDoUpdate({
          target: [searchCounts.day, searchCounts.locale, searchCounts.query],
          set: { searches: sql`${searchCounts.searches} + 1` },
        });
    } catch (error) {
      // Without the text: it is a customer's.
      this.logger.debug({ err: error }, 'A search was not counted');
    }
  }

  /** Cannot be turned back into what it is made of without the secret key. */
  private code(parts: readonly string[]): string {
    return createHmac('sha256', this.visitorKey).update(JSON.stringify(parts)).digest('base64url');
  }

  private async withinHourlyLimit(visitor: string): Promise<boolean> {
    try {
      // A code here too: next to the counts, an address would tell who searched (#425 N15).
      await this.rateLimiter.consume(RATE_LIMITS.countedSearchesPerIp, this.code([visitor]));
      return true;
    } catch (error) {
      if (error instanceof ProblemException) return false;
      throw error;
    }
  }

  /** "Часто шукають": the most searched, most first; empty until there are enough searches. */
  async popular(locale: Locale): Promise<StorePopularSearches> {
    const rows = await this.top(MAX_POPULAR_SEARCHES, sql`AND s.locale = ${locale}`);
    return { items: rows.map((row) => row.query) };
  }

  /** Popular searches with a word starting as `q` does, other than `q` itself. */
  async suggested(q: string, locale: Locale): Promise<string[]> {
    const text = searchKey(q);
    const start = escapeLike(text);
    const rows = await this.top(
      MAX_SUGGESTED_SEARCHES,
      sql`AND s.locale = ${locale} AND s.query <> ${text}
        AND (s.query LIKE ${`${start}%`} OR s.query LIKE ${`% ${start}%`})`,
    );
    return rows.map((row) => row.query);
  }

  /** What customers may be shown, with counts, and what staff have hidden. */
  async forStaff(): Promise<AdminSearches> {
    const hidden = await this.db.select().from(hiddenSearches).orderBy(desc(hiddenSearches.id));
    const popular = await this.top(ADMIN_POPULAR);
    return {
      popular: popular.map(({ query, locale, total }) => ({ query, locale, searches: total })),
      hidden: hidden.map(toHidden),
    };
  }

  /**
   * Hides a search from customers in every language, whatever its punctuation; hiding it again
   * changes nothing.
   */
  async hide(request: HideSearchRequest, context: AuditContext): Promise<AdminHiddenSearch> {
    const query = searchKey(request.query);
    return this.db.transaction(async (tx) => {
      const [hidden] = await tx
        .select()
        .from(hiddenSearches)
        .where(sameWords(query))
        .orderBy(hiddenSearches.id)
        .limit(1);
      if (hidden !== undefined) return toHidden(hidden);
      const [created] = await tx
        .insert(hiddenSearches)
        .values({ query })
        .onConflictDoNothing({ target: hiddenSearches.query })
        .returning();
      if (created === undefined) {
        const [existing] = await tx
          .select()
          .from(hiddenSearches)
          .where(eq(hiddenSearches.query, query));
        // Shown again by someone else between the two statements.
        if (existing === undefined) throw notFound('hidden search');
        return toHidden(existing);
      }
      await this.audit.record(
        {
          action: 'search.hidden',
          entityType: 'hidden_search',
          entityId: created.id,
          changes: { query: { from: null, to: query } },
        },
        context,
        tx,
      );
      return toHidden(created);
    });
  }

  /**
   * Lets customers see it again, once it is popular. Another spelling of it would keep it hidden,
   * so those go too: two people may hide two at the same moment, and older ones were not compared.
   */
  async show(id: string, context: AuditContext): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [asked] = await tx.select().from(hiddenSearches).where(eq(hiddenSearches.id, id));
      if (asked === undefined) throw notFound('hidden search');
      const removed = await tx.delete(hiddenSearches).where(sameWords(asked.query)).returning();
      // Shown by someone else between the two statements.
      if (removed.length === 0) throw notFound('hidden search');
      for (const { id: entityId, query } of removed) {
        await this.audit.record(
          {
            action: 'search.shown',
            entityType: 'hidden_search',
            entityId,
            changes: { query: { from: query, to: null } },
          },
          context,
          tx,
        );
      }
    });
  }

  private async top(limit: number, only: SQL = sql``) {
    // Sorted first, so that only the texts up to the limit are looked up in the catalog.
    const result = await this.db.execute(sql`
      WITH searched AS MATERIALIZED (
        SELECT s.query, s.locale, sum(s.searches) AS total, ${wordsOf(sql`s.query`)} AS words
        FROM search_counts s
        WHERE s.day > ${TODAY} - ${POPULAR_DAYS}::int ${only}
        GROUP BY s.query, s.locale
        HAVING sum(s.searches) >= ${POPULAR_FROM}
        ORDER BY total DESC, s.query, s.locale
      )
      SELECT query, locale, total FROM searched
      WHERE words NOT IN (SELECT ${wordsOf(sql`h.query`)} FROM hidden_searches h)
        AND ${everyWordInCatalog(sql`words`)}
      ORDER BY total DESC, query, locale
      LIMIT ${limit}
    `);
    return z.array(popularRowSchema).parse(result.rows);
  }
}

/** Hidden searches that differ from `query` at most in punctuation. */
function sameWords(query: string): SQL {
  return sql`${wordsOf(sql`${hiddenSearches.query}`)} = ${wordsOf(sql`${query}`)}`;
}

function toHidden(row: typeof hiddenSearches.$inferSelect): AdminHiddenSearch {
  return { id: row.id, query: row.query, createdAt: row.createdAt.toISOString() };
}

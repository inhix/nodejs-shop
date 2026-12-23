import { createHmac, hkdfSync } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { MAX_POPULAR_SEARCHES, MAX_SUGGESTED_SEARCHES } from '@shop/contracts';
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
import { escapeLike } from './search.js';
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

/** A visitor's same search counts again after this long (decision 7). */
const SEEN_SECONDS = 24 * 60 * 60;

/** How many popular searches staff see. */
const ADMIN_POPULAR = 50;

/** The database's day, in UTC: every instance then writes the same one. */
export const TODAY = sql`(now() AT TIME ZONE 'UTC')::date`;

const popularRowSchema = z.object({
  query: z.string(),
  locale: z.enum(['uk', 'en']),
  total: z.coerce.number().int(),
});

/**
 * Popular searches (ADR 0035): how often each text was searched per day, never by whom. Redis
 * remembers for a day that a visitor's search was counted, as a code that cannot be turned back.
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
      const code = createHmac('sha256', this.visitorKey)
        .update(JSON.stringify([visitor, search.locale, query]))
        .digest('base64url');
      const first = await withinDeadline(
        this.redis.set(`search-seen:${code}`, '1', { NX: true, EX: SEEN_SECONDS }),
      );
      if (first === null) return;
      if (!(await this.withinHourlyLimit(visitor))) return;
      await this.db
        .insert(searchCounts)
        .values({ day: TODAY, locale: search.locale, query, searches: 1 })
        .onConflictDoUpdate({
          target: [searchCounts.day, searchCounts.locale, searchCounts.query],
          set: { searches: sql`${searchCounts.searches} + 1`, updatedAt: sql`now()` },
        });
    } catch (error) {
      // Without the text: it is a customer's.
      this.logger.debug({ err: error }, 'A search was not counted');
    }
  }

  private async withinHourlyLimit(visitor: string): Promise<boolean> {
    try {
      await this.rateLimiter.consume(RATE_LIMITS.countedSearchesPerIp, visitor);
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

  /** Hides a search from customers in both languages; hiding it again changes nothing. */
  async hide(request: HideSearchRequest, context: AuditContext): Promise<AdminHiddenSearch> {
    const query = searchKey(request.query);
    return this.db.transaction(async (tx) => {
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

  /** Lets customers see it again, once it is popular. */
  async show(id: string, context: AuditContext): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [removed] = await tx
        .delete(hiddenSearches)
        .where(eq(hiddenSearches.id, id))
        .returning();
      if (removed === undefined) throw notFound('hidden search');
      await this.audit.record(
        {
          action: 'search.shown',
          entityType: 'hidden_search',
          entityId: id,
          changes: { query: { from: removed.query, to: null } },
        },
        context,
        tx,
      );
    });
  }

  private async top(limit: number, only: SQL = sql``) {
    const result = await this.db.execute(sql`
      SELECT s.query, s.locale, sum(s.searches) AS total
      FROM search_counts s
      WHERE s.day > ${TODAY} - ${POPULAR_DAYS}::int ${only}
        AND NOT EXISTS (SELECT 1 FROM hidden_searches h WHERE h.query = s.query)
      GROUP BY s.query, s.locale
      HAVING sum(s.searches) >= ${POPULAR_FROM}
      ORDER BY total DESC, s.query, s.locale
      LIMIT ${limit}
    `);
    return z.array(popularRowSchema).parse(result.rows);
  }
}

function toHidden(row: typeof hiddenSearches.$inferSelect): AdminHiddenSearch {
  return { id: row.id, query: row.query, createdAt: row.createdAt.toISOString() };
}

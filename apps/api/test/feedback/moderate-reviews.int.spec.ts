import { randomUUID } from 'node:crypto';

import {
  adminReviewListSchema,
  adminReviewSchema,
  problemDetailsSchema,
  REVIEW_NOT_APPROVED,
  REVIEW_PHOTOS_NOT_READY,
  storeReviewListSchema,
} from '@shop/contracts';
import type { AdminReview } from '@shop/contracts';
import { and, desc, eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { productRatings } from '../../src/catalog/catalog.schema.js';
import { productReviews, reviewPhotos } from '../../src/feedback/feedback.schema.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { ReviewShop } from '../support/review-shop.js';
import type { TestAccount, TestProduct } from '../support/review-shop.js';

describe('staff check reviews (real Postgres and SeaweedFS, Redis down; #822, ADR 0059)', () => {
  let shop: ReviewShop;
  let staff: TestAccount;

  beforeAll(async () => {
    shop = await ReviewShop.open();
    staff = await shop.account({ role: 'staff' });
  });

  afterAll(async () => {
    await shop.close();
  });

  const codeOf = (response: { json: () => unknown }) =>
    problemDetailsSchema.parse(response.json()).code;

  /** A review that waits, as staff see it. */
  async function waiting(product: TestProduct, change: object = {}): Promise<AdminReview> {
    const sent = await shop.review(product, { email: `${randomUUID()}@example.com`, ...change });
    expect(sent.statusCode).toBe(204);
    await shop.runPhotoJobs();
    return seenByStaff(product);
  }

  /** The product's newest review in this status. */
  async function seenByStaff(product: TestProduct, status = 'pending'): Promise<AdminReview> {
    const answer = await shop.call('GET', `/admin/reviews?status=${status}&limit=100`, {
      token: staff.token,
    });
    const found = adminReviewListSchema
      .parse(answer.json())
      .items.filter((review) => review.product.id === product.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (found === undefined) throw new Error('Staff do not see the review');
    return found;
  }

  const act = (review: AdminReview, action: 'approve' | 'refuse' | 'reply', body: object) =>
    shop.call(action === 'reply' ? 'PUT' : 'POST', `/admin/reviews/${review.id}/${action}`, {
      token: staff.token,
      body: { version: review.version, ...body },
    });

  async function approve(review: AdminReview, photoIds: string[] = []): Promise<AdminReview> {
    const answer = await act(review, 'approve', { photoIds });
    expect(answer.statusCode).toBe(200);
    await shop.runPhotoJobs();
    return adminReviewSchema.parse(answer.json());
  }

  async function shown(product: TestProduct, query = '') {
    const answer = await shop.call('GET', `/store/products/${product.slug}/reviews${query}`);
    expect(answer.statusCode).toBe(200);
    return { body: answer.body, ...storeReviewListSchema.parse(answer.json()) };
  }

  async function ratingOf(product: TestProduct) {
    const [row] = await shop.db
      .select({ count: productRatings.count, sum: productRatings.sum })
      .from(productRatings)
      .where(eq(productRatings.productId, product.id));
    return row;
  }

  describe('who may', () => {
    it('only staff and administrators', async () => {
      const product = await shop.product();
      const review = await waiting(product, { photos: [await shop.photo()] });
      const customer = await shop.account();
      const photo = `/admin/review-photos/${review.photos[0]?.id ?? ''}`;

      for (const [token, code] of [
        [undefined, 'unauthenticated'],
        // Not a missing second factor, which is a 403 as well.
        [customer.token, 'forbidden'],
      ] as const) {
        const as = token === undefined ? {} : { token };
        expect(codeOf(await shop.call('GET', '/admin/reviews', as))).toBe(code);
        expect(codeOf(await shop.call('GET', photo, as))).toBe(code);
        for (const [action, body] of [
          ['approve', { photoIds: [] }],
          ['refuse', { reason: 'spam' }],
          ['reply', { reply: 'Дякуємо!' }],
        ] as const) {
          const url = `/admin/reviews/${review.id}/${action}`;
          const answer = await shop.call(action === 'reply' ? 'PUT' : 'POST', url, {
            ...as,
            body: { version: review.version, ...body },
          });
          expect(codeOf(answer)).toBe(code);
        }
      }
      const admin = await shop.account({ role: 'admin' });
      expect((await shop.call('GET', '/admin/reviews', admin)).statusCode).toBe(200);
      expect((await shown(product)).items).toEqual([]);
    });
  });

  describe('before staff decide', () => {
    it('shows customers nothing, and staff everything they need', async () => {
      const product = await shop.product();
      const person = await shop.account();
      const order = await shop.order(product, { userId: person.id });
      await shop.review(product, { rating: 4 }, { token: person.token });

      const review = await seenByStaff(product);

      expect(review).toMatchObject({
        product: { slug: product.slug, name: 'Льон' },
        email: person.email,
        verified: true,
        rating: 4,
        status: 'pending',
        order: { id: order.id },
      });
      expect(await shown(product)).toMatchObject({ items: [], summary: null });
      expect(await ratingOf(product)).toBeUndefined();
    });

    it('lets staff look at a photo, and nothing may keep it', async () => {
      const review = await waiting(await shop.product(), { photos: [await shop.photo()] });
      const photo = `/admin/review-photos/${review.photos[0]?.id ?? ''}`;

      const answer = await shop.call('GET', `${photo}?size=small`, { token: staff.token });

      expect(answer.statusCode).toBe(200);
      expect(answer.headers).toMatchObject({
        'content-type': 'image/webp',
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      });
      expect((await sharp(answer.rawPayload).metadata()).width).toBe(400);
      const none = await shop.call('GET', `/admin/review-photos/${randomUUID()}`, {
        token: staff.token,
      });
      expect(none.statusCode).toBe(404);
    });
  });

  describe('allowing', () => {
    it('shows the review without the address or the order, and refreshes the product’s page', async () => {
      const product = await shop.product();
      const person = await shop.account();
      const order = await shop.order(product, { userId: person.id });
      await shop.review(product, { rating: 4 }, { token: person.token });
      await shop.db.delete(outboxEvents);

      await approve(await seenByStaff(product));

      const page = await shown(product);
      expect(page.items).toMatchObject([
        { author: 'Олена', verified: true, rating: 4, photos: [], reply: null },
      ]);
      expect(page.summary).toEqual({ count: 1, average: 4, stars: [0, 0, 0, 1, 0] });
      for (const secret of [person.email, person.id, order.id]) {
        expect(page.body).not.toContain(secret);
      }
      const events = await shop.db
        .select({ id: outboxEvents.aggregateId })
        .from(outboxEvents)
        .where(eq(outboxEvents.eventType, 'catalog.changed'));
      expect(events).toEqual([{ id: product.id }]);
    });

    it('publishes only the chosen photos and deletes the others', async () => {
      const product = await shop.product();
      const review = await waiting(product, { photos: [await shop.photo(), await shop.photo()] });
      const [first, second] = review.photos;
      const keys = (await shop.photosOf(review.id)).map(({ key }) => key ?? '');
      expect(await shop.isPublic(keys[0] ?? '')).toBe(false);

      const approved = await approve(review, [first?.id ?? '']);

      expect(approved.photos).toEqual([{ id: first?.id, state: 'ready', published: true }]);
      const [item] = (await shown(product)).items;
      expect(item?.photos).toHaveLength(1);
      for (const url of Object.values(item?.photos[0] ?? {})) {
        expect((await fetch(url)).status).toBe(200);
      }
      expect(await shop.isPublic(keys[1] ?? '')).toBe(false);
      const gone = await shop.call('GET', `/admin/review-photos/${second?.id ?? ''}`, {
        token: staff.token,
      });
      expect(gone.statusCode).toBe(404);
    });

    it('names no photo that is not published', async () => {
      const product = await shop.product();
      const review = await waiting(product, { photos: [await shop.photo()] });
      await approve(review, [review.photos[0]?.id ?? '']);
      await shop.db
        .update(reviewPhotos)
        .set({ published: false })
        .where(eq(reviewPhotos.reviewId, review.id));

      expect((await shown(product)).items).toMatchObject([{ photos: [] }]);
    });

    it('waits for photos that are not drawn yet', async () => {
      const product = await shop.product();
      await shop.review(product, { email: 'a@example.com', photos: [await shop.photo()] });

      const answer = await act(await seenByStaff(product), 'approve', { photoIds: [] });

      expect([answer.statusCode, codeOf(answer)]).toEqual([409, REVIEW_PHOTOS_NOT_READY]);
      expect((await shown(product)).items).toEqual([]);
    });

    it('takes no photo of another review', async () => {
      const [product, other] = [await shop.product(), await shop.product()];
      const review = await waiting(product);
      const foreign = await waiting(other, { photos: [await shop.photo()] });

      const answer = await act(review, 'approve', { photoIds: [foreign.photos[0]?.id] });

      expect(answer.statusCode).toBe(400);
      const [photo] = await shop.photosOf(foreign.id);
      expect(await shop.isPublic(photo?.key ?? '')).toBe(false);
    });

    it('leaves no photo in the open when somebody was faster', async () => {
      const product = await shop.product();
      const review = await waiting(product, { photos: [await shop.photo()] });
      const [photo] = await shop.photosOf(review.id);
      expect((await act(review, 'refuse', { reason: 'other' })).statusCode).toBe(200);
      await shop.runPhotoJobs();

      const late = await act(review, 'approve', { photoIds: [photo?.id] });

      expect([late.statusCode, codeOf(late)]).toEqual([409, 'stale_version']);
      expect(await shop.isPublic(photo?.key ?? '')).toBe(false);
    });

    it('puts a person’s new review in place of the one customers saw', async () => {
      const product = await shop.product();
      const email = 'again@example.com';
      const first = await waiting(product, { email, rating: 1, photos: [await shop.photo()] });
      await approve(first, [first.photos[0]?.id ?? '']);
      const [oldPhoto] = await shop.photosOf(first.id);
      await approve(await waiting(product, { email: 'other@example.com', rating: 3 }));
      const second = await waiting(product, { email, rating: 5 });
      expect((await shown(product)).items.map(({ rating }) => rating)).toEqual([3, 1]);

      await approve(second);

      const page = await shown(product);
      expect(page.items.map(({ rating }) => rating)).toEqual([5, 3]);
      expect(page.summary).toMatchObject({ count: 2, average: 4 });
      expect(await ratingOf(product)).toEqual({ count: 2, sum: 8 });
      expect(await shop.isPublic(oldPhoto?.key ?? '')).toBe(false);
    });

    it('counts both of two reviews allowed at once', async () => {
      const product = await shop.product();
      const reviews = [];
      for (const rating of [1, 2, 3, 4, 5, 5]) reviews.push(await waiting(product, { rating }));

      const answers = await Promise.all(
        reviews.map((review) => act(review, 'approve', { photoIds: [] })),
      );

      expect(answers.map(({ statusCode }) => statusCode)).toEqual(reviews.map(() => 200));
      expect(await ratingOf(product)).toEqual({ count: 6, sum: 20 });
      expect((await shown(product)).summary).toEqual({
        count: 6,
        average: 3.3,
        stars: [1, 1, 1, 1, 2],
      });
    });
  });

  describe('refusing', () => {
    it('takes an allowed review and its photos back from customers', async () => {
      const product = await shop.product();
      const review = await waiting(product, { photos: [await shop.photo()] });
      const approved = await approve(review, [review.photos[0]?.id ?? '']);
      const [photo] = await shop.photosOf(review.id);
      expect(await shop.isPublic(photo?.key ?? '')).toBe(true);

      const answer = await act(approved, 'refuse', { reason: 'personal_data' });
      await shop.runPhotoJobs();

      expect(adminReviewSchema.parse(answer.json())).toMatchObject({
        status: 'refused',
        refusalReason: 'personal_data',
      });
      expect(await shown(product)).toMatchObject({ items: [], summary: null });
      expect(await ratingOf(product)).toEqual({ count: 0, sum: 0 });
      expect(await shop.isPublic(photo?.key ?? '')).toBe(false);
      // Staff can still look at it, and change their mind.
      const again = await seenByStaff(product, 'refused');
      await approve(again, [again.photos[0]?.id ?? '']);
      expect(await shop.isPublic(photo?.key ?? '')).toBe(true);
    });

    it('records who decided, without the text, the name or the address', async () => {
      const product = await shop.product();
      const review = await waiting(product, { email: 'logged@example.com', text: 'Погана якість' });

      await act(review, 'refuse', { reason: 'offensive' });

      const [entry] = await shop.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityId, review.id), eq(auditLog.action, 'review.refused')))
        .orderBy(desc(auditLog.id));
      expect(entry).toMatchObject({
        actorId: staff.id,
        changes: {
          status: { from: 'pending', to: 'refused' },
          reason: { from: null, to: 'offensive' },
        },
      });
      expect(JSON.stringify(entry)).not.toMatch(/logged@|Погана|Олена/);
    });
  });

  describe('answering', () => {
    it('shows the shop’s answer, and takes it back', async () => {
      const product = await shop.product();
      const review = await approve(await waiting(product));

      const replied = await act(review, 'reply', { reply: 'Дякуємо!' });
      expect((await shown(product)).items[0]?.reply).toBe('Дякуємо!');

      await act(adminReviewSchema.parse(replied.json()), 'reply', { reply: null });
      expect((await shown(product)).items[0]?.reply).toBeNull();
    });

    it('is for reviews customers see', async () => {
      const answer = await act(await waiting(await shop.product()), 'reply', { reply: 'Так' });
      expect([answer.statusCode, codeOf(answer)]).toEqual([409, REVIEW_NOT_APPROVED]);
    });
  });

  it('refuses a decision about a review that changed since', async () => {
    const review = await waiting(await shop.product());
    await approve(review);
    for (const [action, body] of [
      ['approve', { photoIds: [] }],
      ['refuse', { reason: 'spam' }],
      ['reply', { reply: 'Так' }],
    ] as const) {
      const late = await act(review, action, body);
      expect([late.statusCode, codeOf(late)]).toEqual([409, 'stale_version']);
    }
    const unknown = { ...review, id: randomUUID() };
    expect((await act(unknown, 'approve', { photoIds: [] })).statusCode).toBe(404);
  });

  it('pages both lists without losing or repeating a review', async () => {
    const product = await shop.product();
    const ids: string[] = [];
    for (let n = 0; n < 5; n += 1) ids.push((await approve(await waiting(product))).id);

    const public_: string[] = [];
    for (let cursor = ''; ;) {
      const page = await shown(product, `?limit=2${cursor}`);
      public_.push(...page.items.map(({ id }) => id));
      if (page.nextCursor === null) break;
      cursor = `&cursor=${page.nextCursor}`;
    }
    expect(public_).toEqual(ids.toReversed());

    await shop.db.delete(productReviews).where(eq(productReviews.status, 'pending'));
    const sent: string[] = [];
    for (let n = 0; n < 3; n += 1) sent.push((await waiting(await shop.product())).id);
    const staffIds: string[] = [];
    for (let cursor = ''; ;) {
      const answer = await shop.call('GET', `/admin/reviews?limit=2${cursor}`, {
        token: staff.token,
      });
      const page = adminReviewListSchema.parse(answer.json());
      staffIds.push(...page.items.map(({ id }) => id));
      if (page.nextCursor === null) break;
      cursor = `&cursor=${page.nextCursor}`;
    }
    expect(staffIds).toEqual(sent);
  });

  it('shows no reviews of a product that is not on sale', async () => {
    const draft = await shop.product('draft');
    expect((await shop.call('GET', `/store/products/${draft.slug}/reviews`)).statusCode).toBe(404);
  });
});

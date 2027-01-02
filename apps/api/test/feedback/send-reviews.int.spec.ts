import {
  INVALID_REVIEW_TOKEN,
  MAX_CUSTOMER_PHOTO_BYTES,
  MAX_REVIEW_LENGTH,
  orderReviewsSchema,
  ORDER_TOKEN_HEADER,
  problemDetailsSchema,
  REVIEW_EMAIL_REQUIRED,
  REVIEW_PHOTO_UNKNOWN,
  validationProblemSchema,
} from '@shop/contracts';
import { ListObjectsV2Command } from '@aws-sdk/client-s3';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { productReviews, reviewPhotos } from '../../src/feedback/feedback.schema.js';
import {
  REFUSED_REVIEW_RETENTION_DAYS,
  ReviewCleanupJob,
} from '../../src/feedback/review-cleanup.job.js';
import { RATE_LIMITS } from '../../src/http/rate-limit/policies.js';
import { ReviewShop } from '../support/review-shop.js';
import type { TestProduct } from '../support/review-shop.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const STRANGER = { email: 'visitor@example.com' };

describe('sending a review (real Postgres and SeaweedFS, Redis down; #822, ADR 0059)', () => {
  let shop: ReviewShop;

  beforeAll(async () => {
    shop = await ReviewShop.open();
  });

  afterAll(async () => {
    await shop.close();
  });

  const fieldError = (response: { json: () => unknown }) => {
    const [error] = validationProblemSchema.parse(response.json()).errors;
    return [error?.pointer, error?.code];
  };

  async function linkOf(product: TestProduct, order: { id: string; token: string }) {
    const answer = await shop.call('GET', `/store/orders/${order.id}/reviews?locale=uk`, {
      headers: { [ORDER_TOKEN_HEADER]: order.token },
    });
    expect(answer.statusCode).toBe(200);
    const { token, products } = orderReviewsSchema.parse(answer.json());
    expect(products).toEqual([{ slug: product.slug, name: 'Льон' }]);
    return token ?? '';
  }

  async function privateFiles(): Promise<string[]> {
    const { Contents = [] } = await shop.storage.client.send(
      new ListObjectsV2Command({ Bucket: shop.storage.privateBucket }),
    );
    return Contents.map(({ Key = '' }) => Key);
  }

  describe('who proved a purchase', () => {
    it('takes a visitor’s review without the badge', async () => {
      const product = await shop.product();

      const answer = await shop.review(product, STRANGER);

      expect(answer.statusCode).toBe(204);
      expect(answer.body).toBe('');
      expect(await shop.reviewsOf(product)).toMatchObject([
        {
          status: 'pending',
          verified: false,
          orderId: null,
          userId: null,
          email: STRANGER.email,
          authorName: 'Олена',
          rating: 5,
        },
      ]);
    });

    it('answers the same for a typed address that bought the product, without the badge', async () => {
      const product = await shop.product();
      await shop.order(product, { email: 'buyer@example.com' });
      const unknown = await shop.review(product, STRANGER);

      const known = await shop.review(product, { email: 'buyer@example.com' });

      expect([known.statusCode, known.body]).toEqual([unknown.statusCode, unknown.body]);
      const rows = await shop.reviewsOf(product);
      expect(rows.map(({ verified, orderId }) => [verified, orderId])).toEqual([
        [false, null],
        [false, null],
      ]);
    });

    it('gives the badge to an account with a delivered order', async () => {
      const product = await shop.product();
      const person = await shop.account();
      const order = await shop.order(product, { userId: person.id });

      await shop.review(product, {}, { token: person.token });

      expect(await shop.reviewsOf(product)).toMatchObject([
        { verified: true, orderId: order.id, userId: person.id, email: person.email },
      ]);
    });

    it('counts a guest’s order for an account only once its address is confirmed', async () => {
      const product = await shop.product();
      const confirmed = await shop.account();
      const unconfirmed = await shop.account({ verified: false });
      await shop.order(product, { email: confirmed.email });
      await shop.order(product, { email: unconfirmed.email });

      await shop.review(product, {}, { token: confirmed.token });
      await shop.review(product, {}, { token: unconfirmed.token });

      const rows = await shop.reviewsOf(product);
      expect(rows.map(({ userId, verified }) => [userId, verified])).toEqual([
        [confirmed.id, true],
        [unconfirmed.id, false],
      ]);
    });

    it.each([
      ['not delivered yet', { status: 'shipped' }],
      ['refunded', { status: 'refunded' }],
      ['only of a sample', { kind: 'sample' }],
    ] as const)('gives no badge for an order %s', async (_case, order) => {
      const product = await shop.product();
      const person = await shop.account();
      await shop.order(product, { ...order, userId: person.id });

      await shop.review(product, {}, { token: person.token });

      expect(await shop.reviewsOf(product)).toMatchObject([{ verified: false, orderId: null }]);
    });

    it('gives no badge for another product, or somebody else’s order', async () => {
      const [bought, other] = [await shop.product(), await shop.product()];
      const [buyer, stranger] = [await shop.account(), await shop.account()];
      await shop.order(bought, { userId: buyer.id });

      await shop.review(other, {}, { token: buyer.token });
      await shop.review(bought, {}, { token: stranger.token });

      expect(await shop.reviewsOf(other)).toMatchObject([{ verified: false }]);
      expect(await shop.reviewsOf(bought)).toMatchObject([{ verified: false }]);
    });

    it('gives a guest the badge by the link of the order’s page', async () => {
      const product = await shop.product();
      const order = await shop.order(product, { email: 'guest-1@example.com' });
      const token = await linkOf(product, order);

      expect((await shop.review(product, { token })).statusCode).toBe(204);

      expect(await shop.reviewsOf(product)).toMatchObject([
        { verified: true, orderId: order.id, email: 'guest-1@example.com', userId: null },
      ]);
    });

    it('refuses a link that proves nothing, instead of dropping the badge in silence', async () => {
      const [product, other] = [await shop.product(), await shop.product()];
      const token = await linkOf(product, await shop.order(product));

      const changed = token.replace(/\.(.)([^.]*)$/, (_all, first: string, rest: string) =>
        ['.', first === 'A' ? 'B' : 'A', rest].join(''),
      );
      for (const body of [{ token: changed }, { token: 'made-up-by-somebody' }]) {
        const answer = await shop.review(product, { ...body, ...STRANGER });
        expect(answer.statusCode).toBe(400);
        expect(fieldError(answer)).toEqual(['/token', INVALID_REVIEW_TOKEN]);
      }
      expect(fieldError(await shop.review(other, { token }))).toEqual([
        '/token',
        INVALID_REVIEW_TOKEN,
      ]);
      expect(await shop.reviewsOf(product)).toEqual([]);
    });
  });

  describe('GET /store/orders/{id}/reviews', () => {
    const offered = async (orderId: string, options: object = {}) =>
      orderReviewsSchema.parse(
        (await shop.call('GET', `/store/orders/${orderId}/reviews?locale=uk`, options)).json(),
      );
    const NOTHING = { token: null, products: [] };

    it('offers nothing to anybody else, and nothing before the parcel was handed over', async () => {
      const product = await shop.product();
      const [owner, stranger] = [await shop.account(), await shop.account()];
      const order = await shop.order(product, { userId: owner.id });
      const shipped = await shop.order(product, { userId: owner.id, status: 'shipped' });

      expect(await offered(order.id)).toEqual(NOTHING);
      expect(await offered(order.id, { token: stranger.token })).toEqual(NOTHING);
      expect(await offered(order.id, { headers: { [ORDER_TOKEN_HEADER]: order.token } })).toEqual(
        NOTHING,
      );
      expect(await offered(shipped.id, { token: owner.token })).toEqual(NOTHING);
      expect((await offered(order.id, { token: owner.token })).products).toHaveLength(1);
    });

    it('leaves out samples, products off sale and products already reviewed', async () => {
      const [sample, hidden, reviewed] = [
        await shop.product(),
        await shop.product('draft'),
        await shop.product(),
      ];
      const email = 'guest-2@example.com';
      const headers = (order: { token: string }) => ({
        headers: { [ORDER_TOKEN_HEADER]: order.token },
      });
      for (const [product, kind] of [
        [sample, 'sample'],
        [hidden, 'product'],
      ] as const) {
        const order = await shop.order(product, { kind, email });
        expect(await offered(order.id, headers(order))).toEqual(NOTHING);
      }
      const order = await shop.order(reviewed, { email });
      const { token } = await offered(order.id, headers(order));
      await shop.review(reviewed, { token });

      expect(await offered(order.id, headers(order))).toEqual(NOTHING);
    });
  });

  describe('one review per person', () => {
    it('replaces the review that still waits', async () => {
      const product = await shop.product();
      await shop.review(product, { ...STRANGER, rating: 1 });
      await shop.review(product, { ...STRANGER, rating: 4 });

      expect(await shop.reviewsOf(product)).toMatchObject([{ rating: 4 }]);
    });

    it('keeps one when two come at once', async () => {
      const product = await shop.product();

      const answers = await Promise.all(
        [1, 2, 3, 4].map((rating) => shop.review(product, { ...STRANGER, rating })),
      );

      expect(answers.map(({ statusCode }) => statusCode)).toEqual([204, 204, 204, 204]);
      expect(await shop.reviewsOf(product)).toHaveLength(1);
    });

    it('never lets a typed address touch the review of the person it belongs to', async () => {
      const product = await shop.product();
      const person = await shop.account();
      await shop.review(product, { rating: 5 }, { token: person.token });

      await shop.review(product, { email: person.email, rating: 1 });

      expect((await shop.reviewsOf(product)).map(({ rating }) => rating)).toEqual([5, 1]);
    });

    it('treats a guest’s link and the confirmed account with its address as one person', async () => {
      const product = await shop.product();
      const person = await shop.account();
      const order = await shop.order(product, { email: person.email });
      await shop.review(product, { token: await linkOf(product, order), rating: 3 });

      await shop.review(product, { rating: 4 }, { token: person.token });

      expect(await shop.reviewsOf(product)).toMatchObject([{ rating: 4, userId: person.id }]);
    });

    it('leaves the one customers see until staff allow the new one', async () => {
      const product = await shop.product();
      await shop.review(product, { ...STRANGER, rating: 5 });
      await shop.db
        .update(productReviews)
        .set({ status: 'approved' })
        .where(eq(productReviews.productId, product.id));

      await shop.review(product, { ...STRANGER, rating: 2 });

      const rows = await shop.reviewsOf(product);
      expect(rows.map(({ status, rating }) => [status, rating])).toEqual([
        ['approved', 5],
        ['pending', 2],
      ]);
    });
  });

  describe('what is refused', () => {
    it.each([
      ['no stars', { rating: 0 }],
      ['half a star', { rating: 4.5 }],
      ['six stars', { rating: 6 }],
      ['no text', { text: '  ' }],
      ['a text that is too long', { text: 'а'.repeat(MAX_REVIEW_LENGTH + 1) }],
      ['no name', { name: ' ' }],
      ['a name with a line break', { name: 'Олена\nКоваль' }],
      ['a wrong email', { email: 'olena' }],
      ['a badge asked for', { verified: true }],
      ['the key of another file', { photos: ['products/one.jpg'] }],
      ['three photos', { photos: [1, 2, 3].map((n) => uploadKey(n)) }],
      ['one photo twice', { photos: [uploadKey(1), uploadKey(1)] }],
    ])('%s', async (_case, change) => {
      const product = await shop.product();
      expect((await shop.review(product, { ...STRANGER, ...change })).statusCode).toBe(400);
      expect(await shop.reviewsOf(product)).toEqual([]);
    });

    it('a visitor without an address', async () => {
      const answer = await shop.review(await shop.product());
      expect(answer.statusCode).toBe(400);
      expect(fieldError(answer)).toEqual(['/email', REVIEW_EMAIL_REQUIRED]);
    });

    it('a product that is not on sale', async () => {
      const draft = await shop.product('draft');
      expect((await shop.review(draft, STRANGER)).statusCode).toBe(404);
    });

    it('more than the limit from one IP, even with Redis down; mistakes do not count', async () => {
      const product = await shop.product();
      const ip = shop.nextIp();
      expect((await shop.review(product, { rating: 9 }, { ip })).statusCode).toBe(400);
      for (let sent = 0; sent < RATE_LIMITS.reviewsPerIp.limit; sent += 1) {
        expect((await shop.review(product, STRANGER, { ip })).statusCode).toBe(204);
      }
      const refused = await shop.review(product, STRANGER, { ip });
      expect(refused.statusCode).toBe(429);
      expect(problemDetailsSchema.parse(refused.json()).code).toBe('rate_limited');
    });
  });

  describe('photos', () => {
    it('are drawn anew by the worker, and nobody outside can open them', async () => {
      const product = await shop.product();
      const upload = await shop.photo();
      await shop.review(product, { ...STRANGER, photos: [upload] });
      const [review] = await shop.reviewsOf(product);
      expect(await shop.photosOf(review?.id ?? '')).toMatchObject([{ state: 'waiting' }]);

      await shop.runPhotoJobs();

      const [photo] = await shop.photosOf(review?.id ?? '');
      expect(photo).toMatchObject({ state: 'ready', published: false });
      const files = await privateFiles();
      expect(files).toContain(photo?.key);
      expect(files).not.toContain(upload);
      expect(await shop.isPublic(photo?.key ?? '')).toBe(false);
    });

    it('are left out when the file is no photo', async () => {
      const product = await shop.product();
      // The first bytes of a JPEG, and nothing of a picture after them.
      const broken = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 1)]);
      const { key } = (await shop.sendPhoto(broken)).json<{ key: string }>();
      await shop.review(product, { ...STRANGER, photos: [key] });

      await shop.runPhotoJobs();

      const [review] = await shop.reviewsOf(product);
      expect(await shop.photosOf(review?.id ?? '')).toMatchObject([
        { state: 'unreadable', key: null },
      ]);
    });

    it('have to be there, and belong to one review', async () => {
      const [product, other] = [await shop.product(), await shop.product()];
      const missing = await shop.review(product, { ...STRANGER, photos: [uploadKey(7)] });
      expect(fieldError(missing)).toEqual(['/photos/0', REVIEW_PHOTO_UNKNOWN]);
      const key = await shop.photo();
      expect((await shop.review(product, { ...STRANGER, photos: [key] })).statusCode).toBe(204);

      const again = await shop.review(other, { email: 'thief@example.com', photos: [key] });

      expect(fieldError(again)).toEqual(['/photos/0', REVIEW_PHOTO_UNKNOWN]);
      expect(await shop.reviewsOf(other)).toEqual([]);
    });

    it('go with a review that was replaced', async () => {
      const product = await shop.product();
      await shop.review(product, { ...STRANGER, photos: [await shop.photo()] });
      await shop.runPhotoJobs();
      const [old] = await shop.reviewsOf(product);
      const [photo] = await shop.photosOf(old?.id ?? '');
      const waiting = await shop.photo();

      await shop.review(product, { ...STRANGER, photos: [waiting] });
      await shop.review(product, STRANGER);
      await shop.runPhotoJobs();

      const files = await privateFiles();
      expect(files).not.toContain(photo?.key);
      expect(files).not.toContain(waiting);
    });

    it('are refused when they are something else', async () => {
      const file = await shop.jpeg();
      expect((await shop.sendPhoto(Buffer.from('<svg onload=alert(1)>'))).statusCode).toBe(400);
      expect((await shop.sendPhoto(file, 'image/png')).statusCode).toBe(400);
      expect((await shop.sendPhoto(file, 'image/svg+xml')).statusCode).toBe(415);
      expect((await shop.sendPhoto(Buffer.alloc(MAX_CUSTOMER_PHOTO_BYTES + 1))).statusCode).toBe(
        413,
      );
      expect(
        (await shop.call('POST', '/store/review-photos', { body: { file: 'x' } })).statusCode,
      ).toBe(400);
    });

    it('are limited per IP', async () => {
      const ip = shop.nextIp();
      const file = await shop.jpeg();
      for (let sent = 0; sent < RATE_LIMITS.reviewPhotosPerIp.limit; sent += 1) {
        expect((await shop.sendPhoto(file, 'image/jpeg', ip)).statusCode).toBe(201);
      }
      expect((await shop.sendPhoto(file, 'image/jpeg', ip)).statusCode).toBe(429);
    });
  });

  it('a deleted account leaves its stars and text, and nothing else', async () => {
    const [seen, unseen] = [await shop.product(), await shop.product()];
    const [person, admin] = [await shop.account(), await shop.account({ role: 'admin' })];
    await shop.order(seen, { userId: person.id, status: 'completed' });
    await shop.review(seen, { photos: [await shop.photo()] }, { token: person.token });
    await shop.review(unseen, { photos: [await shop.photo()] }, { token: person.token });
    // Typed before they signed up: theirs too, as the address is confirmed.
    await shop.review(unseen, { email: person.email });
    await shop.review(unseen, STRANGER);
    await shop.runPhotoJobs();
    const [review] = await shop.reviewsOf(seen);
    const id = review?.id ?? '';
    await shop.db
      .update(productReviews)
      .set({ status: 'approved' })
      .where(eq(productReviews.id, id));
    await shop.db
      .update(reviewPhotos)
      .set({ published: true })
      .where(eq(reviewPhotos.reviewId, id));
    const photos = await shop.db
      .select({ key: reviewPhotos.key })
      .from(reviewPhotos)
      .where(
        inArray(
          reviewPhotos.reviewId,
          [...(await shop.reviewsOf(seen)), ...(await shop.reviewsOf(unseen))].map((r) => r.id),
        ),
      );
    expect(photos).toHaveLength(2);

    const answer = await shop.call('POST', `/admin/users/${person.id}/deletion`, {
      token: admin.token,
      body: { email: person.email },
    });
    await shop.runPhotoJobs();

    expect(answer.statusCode).toBe(204);
    expect(await shop.reviewsOf(seen)).toMatchObject([
      {
        rating: 5,
        text: 'Гарний льон, м’який після прання.',
        verified: true,
        status: 'approved',
        userId: null,
        orderId: null,
        email: null,
        authorName: null,
        authorKey: `deleted:${id}`,
      },
    ]);
    expect((await shop.reviewsOf(unseen)).map(({ email }) => email)).toEqual([STRANGER.email]);
    expect(await shop.photosOf(id)).toEqual([]);
    const files = await privateFiles();
    for (const { key } of photos) expect(files).not.toContain(key);
  });

  it('an account with an unconfirmed address takes nobody else’s review with it', async () => {
    const product = await shop.product();
    const email = 'not-mine@example.com';
    const [person, admin] = [
      await shop.account({ verified: false, email }),
      await shop.account({ role: 'admin' }),
    ];
    await shop.review(product, { email });

    await shop.call('POST', `/admin/users/${person.id}/deletion`, {
      token: admin.token,
      body: { email },
    });

    expect(await shop.reviewsOf(product)).toHaveLength(1);
  });

  it('the daily clean-up deletes long refused reviews and files nobody uses', async () => {
    const product = await shop.product();
    const refusedDaysAgo = async (email: string, days: number) => {
      await shop.review(product, { email });
      await shop.db
        .update(productReviews)
        .set({
          status: 'refused',
          refusalReason: 'spam',
          moderatedAt: sql`now() - make_interval(days => ${days}::int)`,
        })
        .where(eq(productReviews.email, email));
    };
    await refusedDaysAgo('long-ago@example.com', REFUSED_REVIEW_RETENTION_DAYS + 1);
    await refusedDaysAgo('lately@example.com', REFUSED_REVIEW_RETENTION_DAYS - 1);
    await shop.review(product, { email: 'waits@example.com', photos: [await shop.photo()] });
    const [waiting] = (await shop.reviewsOf(product)).slice(-1);
    const [used] = await shop.photosOf(waiting?.id ?? '');
    const unused = await shop.photo();
    const job = shop.worker.get(ReviewCleanupJob);

    await job.run(new Date());
    expect((await shop.reviewsOf(product)).map(({ email }) => email)).toEqual([
      'lately@example.com',
      'waits@example.com',
    ]);
    expect(await privateFiles()).toContain(unused);

    // Two days later. The review refused lately is 91 days old by then.
    await job.run(new Date(Date.now() + 2 * DAY_MS));
    const files = await privateFiles();
    expect(files).not.toContain(unused);
    expect(files).toContain(used?.uploadKey);
  });
});

function uploadKey(n: number): string {
  return `reviews/uploads/00000000-0000-4000-8000-00000000000${String(n)}.jpg`;
}

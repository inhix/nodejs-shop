const MINUTE_MS = 60_000;

export interface RateLimitPolicy {
  /** Part of the Redis key: `ratelimit:<scope>:<key>`. */
  readonly scope: string;
  /** Hits allowed per window; the next one is refused. */
  readonly limit: number;
  readonly windowMs: number;
  /** When Redis is down: let everything through, or count in this instance's memory. */
  readonly whenRedisIsDown: 'allow' | 'count-in-memory';
  /** How the 429 reads when the customer can do more than wait a moment; else `rate_limited`. */
  readonly refusal?: { readonly code: string; readonly detail: string };
}

/**
 * The limits (ADR 0014, #70). Fixed windows: a client can send up to twice a limit across a
 * window boundary, which is acceptable at these numbers.
 */
export const RATE_LIMITS = {
  /** Every request except health probes, per client IP. */
  perIp: { scope: 'ip', limit: 600, windowMs: MINUTE_MS, whenRedisIsDown: 'allow' },
  /** Failed logins from one IP, whatever the email: stops one machine trying many accounts. */
  loginFailuresPerIp: {
    scope: 'login-ip',
    limit: 100,
    windowMs: 15 * MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
  /**
   * Failed logins for one email from one IP. There is deliberately no limit per email across
   * IPs: anyone could then lock a customer out by failing logins on their email.
   */
  loginFailuresPerAccount: {
    scope: 'login-account',
    limit: 10,
    windowMs: 15 * MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
  /**
   * Failed logins on one staff or admin account from all IPs together (ADR 0014). Reaching it
   * only warns staff (the log and an email, #678) and refuses nothing: a guessed password does not get past the second
   * factor (ADR 0037), and a refusal would let anyone keep a staff member out (#423 M9). A success
   * gives its own slot back but never clears the window, so an attack under way stays counted.
   */
  staffLoginFailuresPerAccount: {
    scope: 'login-staff',
    limit: 50,
    windowMs: 60 * MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
  /** The warning above, so that an attack that goes on is not one email per attempt (#686 C3). */
  staffGuessingAlertsPerAccount: {
    scope: 'staff-guessing-alert',
    limit: 1,
    windowMs: 60 * MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
  /** Sign-ups from one IP. 30, as mobile operators put many customers behind one address (#557). */
  registrationsPerIp: {
    scope: 'register-ip',
    limit: 30,
    windowMs: 60 * MINUTE_MS,
    whenRedisIsDown: 'allow',
  },
  /** Checkouts from one IP (#182 H4): each can reserve stock for 30 minutes. */
  checkoutsPerIp: {
    scope: 'checkout-ip',
    limit: 10,
    windowMs: MINUTE_MS,
    whenRedisIsDown: 'allow',
  },
  /**
   * Orders placed from one IP by guests and by accounts whose email is not confirmed, card and cash
   * on delivery together (#423 M6, M7). Each holds stock and sends an email to a typed address, and
   * the limits per cart, phone and account start again with a fresh one. Mobile operators put many
   * customers behind one IP, hence 30, and the way round it: a confirmed email is not limited.
   * Counted before the checkout runs and given back unless it places a new order (ADR 0016). Not
   * keyed on the phone or email: the caller types them, so a script varies them freely, and anyone
   * could block a real customer.
   */
  unconfirmedOrdersPerIp: {
    scope: 'unconfirmed-order-ip',
    limit: 30,
    windowMs: 60 * MINUTE_MS,
    whenRedisIsDown: 'allow',
    refusal: {
      code: 'order_limit',
      detail:
        'Too many orders from this network in the last hour. Try again within an hour, or order from an account with a confirmed email.',
    },
  },
  /**
   * Cancels and switches to cash on delivery from one IP (`POST /store/orders/:id/...`). Each
   * locks the order and its payments and may queue an invoice removal at the provider; a
   * person needs a few, not dozens.
   */
  orderActionsPerIp: {
    scope: 'order-action-ip',
    limit: 10,
    windowMs: MINUTE_MS,
    whenRedisIsDown: 'allow',
  },
  /** Discount code checks from one IP (#293): enough to type a few, too few to guess codes. */
  discountChecksPerIp: {
    scope: 'discount-check-ip',
    limit: 20,
    windowMs: MINUTE_MS,
    whenRedisIsDown: 'allow',
  },
  /**
   * Search suggestions from one IP (#395): a request per pause in typing, so two a second for a
   * whole minute. Refused, the panel only loses its suggestions; the search itself still works.
   */
  suggestionsPerIp: {
    scope: 'suggestions-ip',
    limit: 120,
    windowMs: MINUTE_MS,
    whenRedisIsDown: 'allow',
  },
  /**
   * Product lists and filter counts with a search or a filter, from one IP (#425 N4): they read
   * much of the catalog. A page view makes two, so the customers behind one address share 150
   * searches or filter changes a minute (#557). Browsing by category is not counted.
   */
  catalogSearchesPerIp: {
    scope: 'catalog-search-ip',
    limit: 300,
    windowMs: MINUTE_MS,
    whenRedisIsDown: 'allow',
  },
  /**
   * Searches from one IP that count towards the popular ones (ADR 0035): plenty for a person,
   * and a script cannot fill the table with texts of its own.
   */
  countedSearchesPerIp: {
    scope: 'counted-search-ip',
    limit: 30,
    windowMs: 60 * MINUTE_MS,
    whenRedisIsDown: 'allow',
  },
  /** New guest carts from one IP (#198 L14): each is a row kept for 30 days. */
  guestCartsPerIp: {
    scope: 'guest-cart-ip',
    limit: 30,
    windowMs: MINUTE_MS,
    whenRedisIsDown: 'allow',
  },
  /**
   * Wrong current passwords on `POST /me/password`, per user (a stolen session guessing).
   * Counted in memory while Redis is down, like failed logins (ADR 0016).
   */
  passwordChangeFailuresPerUser: {
    scope: 'password-user',
    limit: 10,
    windowMs: 15 * MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
  /**
   * Passwords really changed on `POST /me/password`, per user (#613): each sends an email, perhaps to
   * an address its owner never confirmed. In memory while Redis is down, as the emails wait.
   */
  passwordChangesPerUser: {
    scope: 'password-changed-user',
    limit: 5,
    windowMs: 60 * MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
  /**
   * Wrong second factor codes, per staff account (ADR 0037). Only someone who knows the password
   * gets to try, and a guess has 3 chances in a million (one per accepted 30-second step), so 5
   * per 15 minutes keep guessing hopeless. In memory while Redis is down, like failed logins.
   */
  secondFactorFailuresPerUser: {
    scope: 'second-factor-user',
    limit: 5,
    windowMs: 15 * MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
  /**
   * Verification emails one user may ask for (#267): one a minute, five a day. In memory while
   * Redis is down: the emails wait in the outbox and would all go out afterwards (#484 Y2).
   */
  verificationEmailsPerUserMinute: {
    scope: 'verify-email-user-minute',
    limit: 1,
    windowMs: MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
  verificationEmailsPerUserDay: {
    scope: 'verify-email-user-day',
    limit: 5,
    windowMs: 24 * 60 * MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
  /**
   * Password reset emails asked for from one IP, whatever the email: stops one machine mailing
   * many customers. Counted in memory while Redis is down, so an outage is no open mail relay.
   */
  passwordResetsPerIp: {
    scope: 'password-reset-ip',
    limit: 20,
    windowMs: 60 * MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
  /**
   * Password reset emails for one email, from any IP: stops anyone flooding a customer's inbox.
   * The worst it does to the customer is delay a reset by an hour; signing in is not limited.
   */
  passwordResetsPerEmail: {
    scope: 'password-reset-email',
    limit: 3,
    windowMs: 60 * MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
  /**
   * Messages from the contact form from one IP (#695): each sends an email to staff. In memory
   * while Redis is down: the emails wait in the outbox and would all go out afterwards.
   */
  supportMessagesPerIp: {
    scope: 'support-message-ip',
    limit: 5,
    windowMs: 60 * MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
  /**
   * "Tell me when it's back" from one IP (#751): room for a few colours of several fabrics, and
   * for a mobile operator's customers who share one.
   */
  backInStockPerIp: {
    scope: 'back-in-stock-ip',
    limit: 30,
    windowMs: 60 * MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
  /** The same for one address, from any IP: nobody confirmed it, so it may be a stranger's. */
  backInStockPerEmail: {
    scope: 'back-in-stock-email',
    limit: 20,
    windowMs: 24 * 60 * MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
  /** Reviews from one IP (#822): a person checks each of them. */
  reviewsPerIp: {
    scope: 'review-ip',
    limit: 10,
    windowMs: 60 * MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
  /** Photos for reviews from one IP (ADR 0060): two for each review, and some sent again. */
  reviewPhotosPerIp: {
    scope: 'review-photo-ip',
    limit: 30,
    windowMs: 60 * MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
  /**
   * Questions to the staff's helper (#549, decision 3): each one costs money. In memory while
   * Redis is down, so an outage does not lift the limit.
   */
  assistantQuestionsPerUser: {
    scope: 'assistant-user',
    limit: 30,
    windowMs: 60 * MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
  /** Product texts (#563), apart from the questions: writing texts must not use those up. */
  productTextsPerUser: {
    scope: 'product-texts-user',
    limit: 30,
    windowMs: 60 * MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
  /** Requests to the developer (#549): each one notifies a person. */
  developerRequestsPerUser: {
    scope: 'developer-requests-user',
    limit: 10,
    windowMs: 24 * 60 * MINUTE_MS,
    whenRedisIsDown: 'count-in-memory',
  },
} as const satisfies Record<string, RateLimitPolicy>;

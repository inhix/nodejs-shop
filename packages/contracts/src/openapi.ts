import { z } from 'zod';
import { createDocument } from 'zod-openapi';
import type {
  ZodOpenApiObject,
  ZodOpenApiOperationObject,
  ZodOpenApiResponseObject,
} from 'zod-openapi';

import { idParamsSchema } from './common/ids.js';
import {
  addStaffNoteRequestSchema,
  staffNoteParamsSchema,
  adminOrderListQuerySchema,
  adminOrderListSchema,
  adminOrderSchema,
  cancelOrderRequestSchema,
  recordReceiptRequestSchema,
  recordRefundRequestSchema,
  changeDeliveryRequestSchema,
  closeParcelRequestSchema,
  returnOrderRequestSchema,
} from './orders/admin-orders.js';
import { attentionListSchema } from './orders/attention.js';
import { adminOverviewSchema } from './orders/overview.js';
import { salesReportQuerySchema, salesReportSchema } from './orders/reports.js';
import {
  adminShipmentSchema,
  bulkShipmentRequestSchema,
  bulkShipmentResponseSchema,
  cancelShipmentQuerySchema,
  createShipmentRequestSchema,
  deliveryCityListSchema,
  pickupPointListSchema,
  printWaybillsQuerySchema,
  storeCitySearchQuerySchema,
  lastDeliverySchema,
  storePickupPointListQuerySchema,
  waybillsPdfSchema,
} from './shipping/shipping.js';
import { paginationQuerySchema } from './common/pagination.js';
import { problemDetailsSchema } from './common/problem-details.js';
import { validationProblemSchema } from './common/validation-problem.js';
import {
  livenessSchema,
  readinessProblemSchema,
  readinessSchema,
  systemStatusProblemSchema,
  systemStatusSchema,
} from './health.js';
import {
  activeSessionListSchema,
  changePasswordRequestSchema,
  loginRequestSchema,
  registerRequestSchema,
  verifyEmailRequestSchema,
  passwordResetConfirmRequestSchema,
  passwordResetRequestSchema,
  sessionSchema,
  currentUserSchema,
  updateProfileRequestSchema,
  userSchema,
} from './users/users.js';
import {
  recoveryCodesSchema,
  secondFactorCodeRequestSchema,
  secondFactorConfirmedSchema,
  secondFactorSetupSchema,
  secondFactorStatusSchema,
  startSecondFactorRequestSchema,
} from './users/second-factor.js';
import {
  adminUserListQuerySchema,
  adminUserListSchema,
  adminUserSchema,
  changeRoleRequestSchema,
  deleteUserRequestSchema,
} from './users/admin-users.js';
import {
  createDetailsTemplateRequestSchema,
  detailsTemplateListSchema,
  detailsTemplateSchema,
  updateDetailsTemplateRequestSchema,
} from './catalog/details-templates.js';
import {
  adminCategoryListSchema,
  adminCategorySchema,
  createCategoryRequestSchema,
  orderCategoriesRequestSchema,
  versionQuerySchema,
  updateCategoryRequestSchema,
} from './catalog/admin-categories.js';
import {
  adminProductListQuerySchema,
  adminProductListSchema,
  adminProductSchema,
  adminVariantSchema,
  createProductRequestSchema,
  updateProductRequestSchema,
  updateVariantRequestSchema,
  variantInputSchema,
} from './catalog/admin-products.js';
import {
  bulkProductPreviewRequestSchema,
  bulkProductPreviewSchema,
  bulkProductRequestSchema,
  bulkProductResponseSchema,
} from './catalog/bulk-products.js';
import {
  addImageRequestSchema,
  addTextImageRequestSchema,
  adminProductImageListSchema,
  adminProductImageSchema,
  orderImagesRequestSchema,
  imageUploadRequestSchema,
  setCategoryImageRequestSchema,
  imageUploadSchema,
  textImageSchema,
  updateImageRequestSchema,
} from './catalog/admin-images.js';
import { setStockRequestSchema, variantStockSchema } from './inventory/stock.js';
import { categoryDetailSchema, moneySchema, productDetailSchema } from './catalog/catalog.js';
import {
  adminHiddenSearchSchema,
  adminSearchesSchema,
  hideSearchRequestSchema,
  storePopularSearchesSchema,
} from './catalog/searches.js';
import {
  storeCategoryListSchema,
  storeCategoryParamsSchema,
  storePopularFabricsSchema,
  storeProductAddressesSchema,
  storeSalesSchema,
  storeLocaleQuerySchema,
  storeProductFacetsQuerySchema,
  storeProductFacetsSchema,
  storeProductListQuerySchema,
  storeProductListSchema,
  storeProductParamsSchema,
  storeSuggestionsQuerySchema,
  storeSuggestionsSchema,
} from './catalog/store.js';
import {
  addCartItemRequestSchema,
  addCartSampleRequestSchema,
  cartItemParamsSchema,
  cartSchema,
  cartTokenHeaderSchema,
  updateCartItemRequestSchema,
} from './cart/cart.js';
import {
  ORDER_TOKEN_HEADER,
  orderListQuerySchema,
  orderListSchema,
  orderLocaleQuerySchema,
  orderParamsSchema,
  orderSchema,
  orderTokenHeaderSchema,
} from './orders/orders.js';
import {
  checkoutRequestSchema,
  idempotencyKeyHeaderSchema,
  placedOrderSchema,
} from './checkout/checkout.js';
import { checkoutOptionsSchema } from './checkout/checkout-options.js';
import {
  adminDiscountCodeListQuerySchema,
  adminDiscountCodeListSchema,
  adminDiscountCodeSchema,
  createDiscountCodeRequestSchema,
  discountCheckRequestSchema,
  discountCheckSchema,
  updateDiscountCodeRequestSchema,
} from './checkout/discount-codes.js';
import {
  adminCodBlockListQuerySchema,
  adminCodBlockListSchema,
  adminCodBlockSchema,
  createCodBlockRequestSchema,
} from './checkout/cod-blocks.js';
import {
  createPaymentRequestSchema,
  paymentAttemptSchema,
  paymentIdempotencyKeyHeaderSchema,
} from './payments/payments.js';
import {
  liqpayCallbackSchema,
  MONOBANK_SIGNATURE_HEADER,
  monobankWebhookBodySchema,
  webhookAckSchema,
} from './payments/webhooks.js';
import {
  adminContactLinksSchema,
  saveContactLinksRequestSchema,
  storeContactLinksSchema,
} from './settings/contact-links.js';
import {
  adminInfoLineSchema,
  saveInfoLineRequestSchema,
  storeInfoLineSchema,
} from './settings/info-line.js';
import {
  adminLanguagesSchema,
  saveLanguagesRequestSchema,
  storeLanguagesSchema,
} from './settings/languages.js';
import {
  adminContactDetailsSchema,
  adminHomePageSchema,
  adminTextPageSchema,
  editedPageParamsSchema,
  pageVersionDetailSchema,
  pageVersionListSchema,
  pageVersionParamsSchema,
  restoredPageSchema,
  restorePageRequestSchema,
  saveContactDetailsRequestSchema,
  saveHomePageRequestSchema,
  saveTextPageRequestSchema,
  storeContactDetailsSchema,
  storeHomePageSchema,
  storeTextPageSchema,
  textPageParamsSchema,
} from './settings/pages.js';
import { backInStockRequestSchema, stopBackInStockRequestSchema } from './catalog/back-in-stock.js';
import { supportMessageRequestSchema } from './support/support-messages.js';
import {
  orderReviewsSchema,
  photoFileSchema,
  reviewRequestSchema,
  uploadedReviewPhotoSchema,
} from './feedback/reviews.js';
import { storeReviewListQuerySchema, storeReviewListSchema } from './feedback/store-reviews.js';
import {
  adminReviewListQuerySchema,
  adminReviewListSchema,
  adminReviewSchema,
  approveReviewSchema,
  refuseReviewSchema,
  replyToReviewSchema,
  reviewPhotoQuerySchema,
} from './feedback/admin-reviews.js';
import { secretTokenSchema } from './common/tokens.js';
import {
  assistantAnswerSchema,
  assistantQuestionSchema,
  assistantStatusSchema,
  sendRequestSchema,
  sentRequestSchema,
} from './assistant/assistant.js';
import { productTextRequestSchema, productTextSchema } from './assistant/product-texts.js';

/** The session token from register or login, sent as `Authorization: Bearer <token>`. */
const SESSION_SECURITY = [{ session: [] }];

/** A session is used when sent, but not required (guests may call). */
/** Guests prove the order is theirs with its token; signed-in customers need not send one. */
const optionalOrderTokenHeader = z.object({
  [ORDER_TOKEN_HEADER]: secretTokenSchema.optional().meta({
    description: 'Guests only: the token returned with the order.',
  }),
});

const OPTIONAL_SESSION: Record<string, string[]>[] = [{ session: [] }, {}];

const cartResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: cartSchema } },
});

const CART_SECURITY_NOTE =
  'The cart of the signed-in customer, or of the guest whose token is in `X-Cart-Token`.';

/** RFC 9110: a 401 names how to authenticate. Webhooks: by the provider's signature. */
const wwwAuthenticate = z.object({
  'WWW-Authenticate': z
    .string()
    .meta({ description: 'The challenge, e.g. `Signature realm="monobank"`.' }),
});

/**
 * Checkout's 409: `cart_not_ready` and `insufficient_stock` name the lines (#185 J15);
 * `price_changed` carries the current total (#245).
 */
const cartProblemSchema = problemDetailsSchema
  .extend({
    variantIds: z
      .array(z.uuid())
      .optional()
      .meta({ description: 'The cart lines (by variant) that cannot be ordered as they are.' }),
    total: moneySchema
      .optional()
      .meta({ description: '`price_changed` only: the total the order would have now.' }),
  })
  .meta({ id: 'CartProblem' });

function cartProblem(description: string) {
  return { description, content: { 'application/problem+json': { schema: cartProblemSchema } } };
}

function problem(description: string) {
  return { description, content: { 'application/problem+json': { schema: problemDetailsSchema } } };
}

/**
 * Invalid input: `validation_error` lists each field in `errors`. A body that is not JSON, or a
 * malformed URL, gets `bad_request` without `errors` (docs/api-conventions.md), so the type is
 * either (#128).
 */
function badRequest(description: string) {
  return {
    description,
    content: {
      'application/problem+json': {
        schema: z.union([validationProblemSchema, problemDetailsSchema]),
      },
    },
  };
}

const invalidRequest = badRequest(
  'The request is invalid: `validation_error` lists each field in `errors`; a malformed body or URL is `bad_request`.',
);

/** Seconds to wait before retrying (ADR 0014, docs/api-conventions.md). */
const retryAfter = z.object({
  'Retry-After': z
    .string()
    .regex(/^\d+$/)
    .meta({ description: 'Seconds to wait before retrying.' }),
});

/** The per-IP limit applies to every route but the health probes; some routes add their own. */
const rateLimited: ZodOpenApiResponseObject = {
  description: 'Too many requests (`rate_limited`). Retry after `Retry-After` seconds.',
  headers: retryAfter,
  content: { 'application/problem+json': { schema: problemDetailsSchema } },
};

const DATABASE_BUSY =
  'The database is busy (`database_busy`); nothing was changed. Retry after `Retry-After` seconds.';

const unauthenticated = problem('No valid session (`unauthenticated`).');

const forbidden = problem(
  'Signed in, but missing the permission (`forbidden`), the second factor has to be set up first (`second_factor_setup_required`), or this session has not passed it (`second_factor_required`).',
);

const incorrectCode = badRequest(
  'Invalid body, or the code is wrong, expired or already used (`incorrect_code`).',
);

const storageUnavailable = problem(
  'Image storage is not responding (`storage_unavailable`); nothing was saved. Retry after `Retry-After` seconds.',
);

const startTextsUnavailable = problem(
  'Nobody has edited this yet, and the storefront did not give its start texts (`start_texts_unavailable`).',
);

/** Every API route. The API's contract test fails if its routes and these paths differ. */
const paths: NonNullable<ZodOpenApiObject['paths']> = {
  '/auth/register': {
    post: {
      operationId: 'register',
      tags: ['auth'],
      summary: 'Create a customer account and sign in',
      requestBody: { content: { 'application/json': { schema: registerRequestSchema } } },
      responses: {
        '201': {
          description: 'The account was created; the response holds its first session.',
          content: { 'application/json': { schema: sessionSchema } },
        },
        '400': invalidRequest,
        '409': problem('The email is already registered (`email_taken`).'),
      },
    },
  },
  '/auth/login': {
    post: {
      operationId: 'login',
      tags: ['auth'],
      summary: 'Sign in with email and password',
      requestBody: { content: { 'application/json': { schema: loginRequestSchema } } },
      responses: {
        '200': {
          description: 'A new session.',
          content: { 'application/json': { schema: sessionSchema } },
        },
        '400': invalidRequest,
        '401': problem('Unknown email or wrong password (`invalid_credentials`).'),
      },
    },
  },
  '/auth/verify-email': {
    post: {
      operationId: 'verifyEmail',
      tags: ['auth'],
      summary: 'Verify an email with the token from the verification link',
      description:
        'The token comes from the link emailed at registration (or on request), valid 24 hours and usable once. It works only in a session of the account it was sent for: anyone can sign up with an address that is not theirs. Confirming a password reset verifies the email too. Staff roles require a verified email.',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: verifyEmailRequestSchema } } },
      responses: {
        '204': {
          description:
            'The email is verified, by this link or before: opening a used link again is no error.',
        },
        '400': badRequest(
          'The request is invalid (`validation_error`, `bad_request`), or the email is not verified and the token is unknown, used or expired (`invalid_verification_token`).',
        ),
        '401': unauthenticated,
        '403': problem(
          'The link belongs to another account (`verification_for_other_account`). It stays usable.',
        ),
      },
    },
  },
  '/me/email-verification': {
    post: {
      operationId: 'resendEmailVerification',
      tags: ['auth'],
      summary: 'Email a new verification link to the signed-in user',
      description:
        'At most one a minute and five a day per user (429 with `Retry-After`). The new link replaces any earlier one.',
      security: SESSION_SECURITY,
      responses: {
        '204': { description: 'A new link is on its way.' },
        '401': unauthenticated,
        '409': problem('The email is already verified (`email_already_verified`).'),
      },
    },
  },
  '/auth/password-reset/request': {
    post: {
      operationId: 'requestPasswordReset',
      tags: ['auth'],
      summary: 'Email a password reset link',
      description:
        'Answers 204 whether or not an account has this email, so the answer reveals nothing. When one does, a link valid for an hour is emailed; a new link replaces any earlier one. Rate limited per client IP and per email (429 with `Retry-After`).',
      requestBody: { content: { 'application/json': { schema: passwordResetRequestSchema } } },
      responses: {
        '204': { description: 'If an account has this email, a link is on its way.' },
        '400': badRequest('The request is invalid (`validation_error`, `bad_request`).'),
      },
    },
  },
  '/auth/password-reset/confirm': {
    post: {
      operationId: 'confirmPasswordReset',
      tags: ['auth'],
      summary: 'Set a new password with the token from the reset link',
      description:
        'The token is usable once, for an hour after the email was sent. The new password follows the registration rules (including the breached-password check), and every session of the user ends; the user signs in again.',
      requestBody: {
        content: { 'application/json': { schema: passwordResetConfirmRequestSchema } },
      },
      responses: {
        '204': { description: 'The password is changed and every session ended.' },
        '400': badRequest(
          'The request is invalid (`validation_error`, with `password_breached` at `/newPassword`), or the token is unknown, used or expired (`invalid_password_reset_token`).',
        ),
      },
    },
  },
  '/auth/logout': {
    post: {
      operationId: 'logout',
      tags: ['auth'],
      summary: 'End the current session',
      security: SESSION_SECURITY,
      responses: {
        '204': { description: 'The session is revoked.' },
        '401': unauthenticated,
      },
    },
  },
  '/me': {
    get: {
      operationId: 'getCurrentUser',
      tags: ['auth'],
      summary: 'The signed-in user',
      security: SESSION_SECURITY,
      responses: {
        '200': {
          description:
            'The user the session belongs to, and when the session ends. Calling it extends the session like any other request (ADR 0012).',
          content: { 'application/json': { schema: currentUserSchema } },
        },
        '401': unauthenticated,
      },
    },
    patch: {
      operationId: 'updateProfile',
      tags: ['auth'],
      summary: 'Change the signed-in user’s name, patronymic or phone',
      description:
        'The phone is stored as +380… and is not confirmed; two accounts may have the same one. Orders already placed keep the contacts they were placed with.',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: updateProfileRequestSchema } } },
      responses: {
        '200': {
          description: 'The user after the change.',
          content: { 'application/json': { schema: userSchema } },
        },
        '400': badRequest('A field is invalid (`validation_error`); a phone with `invalid_phone`.'),
        '401': unauthenticated,
      },
    },
  },
  '/me/password': {
    post: {
      operationId: 'changePassword',
      tags: ['auth'],
      summary: 'Change the password and sign out every other device',
      description: 'At most five changes an hour per user (429 with `Retry-After`).',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: changePasswordRequestSchema } } },
      responses: {
        '200': {
          description: "Every session of the user is ended; this is the device's new one.",
          content: { 'application/json': { schema: sessionSchema } },
        },
        '400': badRequest(
          'Invalid body, wrong current password (`incorrect_password`), a breached new password (`password_breached`) or a new password that is the current one (`password_unchanged`).',
        ),
        '401': unauthenticated,
        '403': problem(
          'Staff only: this session has not passed the second factor (`second_factor_required`).',
        ),
      },
    },
  },
  '/me/second-factor': {
    get: {
      operationId: 'getSecondFactor',
      tags: ['auth'],
      summary: 'How many recovery codes the signed-in user has left',
      security: SESSION_SECURITY,
      responses: {
        '200': {
          description: 'The number of unused recovery codes, never the codes.',
          content: { 'application/json': { schema: secondFactorStatusSchema } },
        },
        '401': unauthenticated,
        '403': problem('This session has not passed the second factor (`second_factor_required`).'),
        '409': problem('The account has no second factor (`second_factor_off`).'),
      },
    },
    post: {
      operationId: 'startSecondFactor',
      tags: ['auth'],
      summary: 'Start setting up an authenticator app (staff and admins)',
      description:
        'Returns a new secret, which does nothing until `POST /me/second-factor/confirm`. An account that has a second factor keeps it until then; replacing it needs a session that passed it. A wrong password is limited to 10 per 15 minutes per user (429 with `Retry-After`).',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: startSecondFactorRequestSchema } } },
      responses: {
        '200': {
          description: 'The secret, for a QR code or for typing in.',
          content: { 'application/json': { schema: secondFactorSetupSchema } },
        },
        '400': badRequest('Invalid body, or a wrong current password (`incorrect_password`).'),
        '401': unauthenticated,
        '403': problem(
          'The user is a customer (`forbidden`), or must pass the current second factor first (`second_factor_required`).',
        ),
      },
    },
  },
  '/me/second-factor/confirm': {
    post: {
      operationId: 'confirmSecondFactor',
      tags: ['auth'],
      summary: 'Turn the second factor on with a first code from the app',
      description:
        'Ends every session of the user, returns a new one for this device that has passed the second factor, and the recovery codes, shown only here. Wrong codes are limited to 5 per 15 minutes per user (429 with `Retry-After`).',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: secondFactorCodeRequestSchema } } },
      responses: {
        '200': {
          description: 'The second factor is on.',
          content: { 'application/json': { schema: secondFactorConfirmedSchema } },
        },
        '400': incorrectCode,
        '401': unauthenticated,
        '403': problem(
          'The user is a customer (`forbidden`), or must pass the current second factor first (`second_factor_required`).',
        ),
        '409': problem('No set-up was started (`second_factor_not_started`).'),
      },
    },
  },
  '/me/second-factor/verify': {
    post: {
      operationId: 'verifySecondFactor',
      tags: ['auth'],
      summary: 'Pass the second factor with a code from the app or a recovery code',
      description:
        'Replaces this session with a new one that staff routes accept. Every code works once. Wrong codes are limited to 5 per 15 minutes per user (429 with `Retry-After`).',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: secondFactorCodeRequestSchema } } },
      responses: {
        '200': {
          description: 'The new session; the old token stops working.',
          content: { 'application/json': { schema: sessionSchema } },
        },
        '400': incorrectCode,
        '401': unauthenticated,
        '409': problem('The account has no second factor (`second_factor_off`).'),
      },
    },
  },
  '/me/second-factor/recovery-codes': {
    post: {
      operationId: 'replaceRecoveryCodes',
      tags: ['auth'],
      summary: 'Get new recovery codes; the earlier ones stop working',
      description:
        'Needs a session that passed the second factor, and a new code from the app (not a recovery code). Wrong codes are limited to 5 per 15 minutes per user (429 with `Retry-After`).',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: secondFactorCodeRequestSchema } } },
      responses: {
        '200': {
          description: 'The new codes, shown only here.',
          content: { 'application/json': { schema: recoveryCodesSchema } },
        },
        '400': incorrectCode,
        '401': unauthenticated,
        '403': problem('This session has not passed the second factor (`second_factor_required`).'),
        '409': problem('The account has no second factor (`second_factor_off`).'),
      },
    },
  },
  '/me/last-delivery': {
    get: {
      operationId: 'getLastDelivery',
      tags: ['orders'],
      summary: 'The branch or locker of the customer’s last order',
      description:
        'For the next checkout. The last of the orders in `GET /me/orders`, whatever became of it; `null` without one, or when its pickup point is closed now.',
      security: SESSION_SECURITY,
      responses: {
        '200': {
          description: 'The city and the pickup point, as they are now.',
          content: { 'application/json': { schema: lastDeliverySchema } },
        },
        '401': unauthenticated,
      },
    },
  },
  '/me/orders': {
    get: {
      operationId: 'listMyOrders',
      tags: ['orders'],
      summary: 'The signed-in customer’s orders, newest first',
      description:
        'Orders placed while signed in, and, once the email is verified, guest orders placed with the same email.',
      security: SESSION_SECURITY,
      requestParams: { query: orderListQuerySchema },
      responses: {
        '200': {
          description: 'One page of orders; follow `nextCursor` for more.',
          content: { 'application/json': { schema: orderListSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
      },
    },
  },
  '/me/orders/{id}': {
    get: {
      operationId: 'getMyOrder',
      tags: ['orders'],
      summary: 'One of the signed-in customer’s orders',
      description:
        'Includes guest orders placed with the customer’s email once it is verified. Any other order answers 404.',
      security: SESSION_SECURITY,
      requestParams: { path: orderParamsSchema, query: orderLocaleQuerySchema },
      responses: {
        '200': {
          description: 'The order, its items as bought, and its timeline.',
          content: { 'application/json': { schema: orderSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '404': problem('No such order among the customer’s own (`not_found`).'),
      },
    },
  },
  '/me/sessions': {
    get: {
      operationId: 'listSessions',
      tags: ['auth'],
      summary: 'Devices the user is signed in on',
      security: SESSION_SECURITY,
      responses: {
        '200': {
          description: 'Active sessions, most recently used first (at most 50).',
          content: { 'application/json': { schema: activeSessionListSchema } },
        },
        '401': unauthenticated,
      },
    },
    delete: {
      operationId: 'revokeOtherSessions',
      tags: ['auth'],
      summary: 'Sign out every other device',
      description:
        'Ends all sessions of the user but the one asking, also those the list leaves out.',
      security: SESSION_SECURITY,
      responses: {
        '204': { description: 'No other session is left.' },
        '401': unauthenticated,
        '403': problem(
          'Staff only: this session has not passed the second factor (`second_factor_required`).',
        ),
      },
    },
  },
  '/me/sessions/{id}': {
    delete: {
      operationId: 'revokeSession',
      tags: ['auth'],
      summary: 'Sign out one device',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      responses: {
        '204': { description: 'The session is ended.' },
        '400': badRequest('The ID is not a UUID (`validation_error`).'),
        '401': unauthenticated,
        '403': problem(
          'Staff only: this session has not passed the second factor (`second_factor_required`).',
        ),
        '404': problem("No such session among the user's own (`not_found`)."),
      },
    },
  },
  '/store/contact-links': {
    get: {
      operationId: 'listStoreContactLinks',
      tags: ['store'],
      summary: 'The shop’s social media and messengers',
      responses: {
        '200': {
          description: 'The links customers see, in order; none when nothing is set.',
          content: { 'application/json': { schema: storeContactLinksSchema } },
        },
      },
    },
  },
  '/store/home-page': {
    get: {
      operationId: 'getStoreHomePage',
      tags: ['store'],
      summary: 'The front page’s texts',
      requestParams: { query: storeLocaleQuerySchema },
      responses: {
        '200': {
          description:
            '`null` until an administrator saves it: the storefront has the start texts.',
          content: { 'application/json': { schema: storeHomePageSchema } },
        },
        '400': invalidRequest,
      },
    },
  },
  '/store/pages/{page}': {
    get: {
      operationId: 'getStoreTextPage',
      tags: ['store'],
      summary: 'A page of the footer',
      requestParams: { path: textPageParamsSchema, query: storeLocaleQuerySchema },
      responses: {
        '200': {
          description:
            '`null` until an administrator saves it: the storefront has the start texts.',
          content: { 'application/json': { schema: storeTextPageSchema } },
        },
        '400': invalidRequest,
      },
    },
  },
  '/store/contact-details': {
    get: {
      operationId: 'getStoreContactDetails',
      tags: ['store'],
      summary: 'The shop’s phone, email and opening hours',
      responses: {
        '200': {
          description:
            '`null` until an administrator saves it: the storefront has the start texts.',
          content: { 'application/json': { schema: storeContactDetailsSchema } },
        },
      },
    },
  },
  '/store/info-line': {
    get: {
      operationId: 'getStoreInfoLine',
      tags: ['store'],
      summary: 'The line of information above the header',
      responses: {
        '200': {
          description: '`null` when it is off. A missing translation is shown in Ukrainian.',
          content: { 'application/json': { schema: storeInfoLineSchema } },
        },
      },
    },
  },
  '/store/languages': {
    get: {
      operationId: 'listStoreLanguages',
      tags: ['store'],
      summary: 'The languages customers can choose',
      responses: {
        '200': {
          description: 'Ukrainian first; it is always there.',
          content: { 'application/json': { schema: storeLanguagesSchema } },
        },
      },
    },
  },
  '/store/support-messages': {
    post: {
      operationId: 'sendSupportMessage',
      tags: ['store'],
      summary: 'Write to the shop',
      description:
        'Goes to the shop’s support address by email, and staff answer from there. At most 5 an hour per IP. Nothing is sent to the address given.',
      requestBody: { content: { 'application/json': { schema: supportMessageRequestSchema } } },
      responses: {
        '204': { description: 'The message is stored; the email follows.' },
        '400': invalidRequest,
        '429': rateLimited,
      },
    },
  },
  '/store/categories': {
    get: {
      operationId: 'listStoreCategories',
      tags: ['store'],
      summary: 'Visible categories, for menus and breadcrumbs',
      requestParams: { query: storeLocaleQuerySchema },
      responses: {
        '200': {
          description:
            'Categories, flat with `parentId` and `sortOrder`, in the requested language, each with its image, product count and lowest price of what is in stock, or of everything when it is all sold out (subcategories included).',
          content: { 'application/json': { schema: storeCategoryListSchema } },
        },
        '400': invalidRequest,
      },
    },
  },
  '/store/categories/{slug}': {
    get: {
      operationId: 'getStoreCategory',
      tags: ['store'],
      summary: 'A category, by its address now or before',
      requestParams: { path: storeCategoryParamsSchema, query: storeLocaleQuerySchema },
      responses: {
        '200': {
          description:
            'The category in the requested language, with its text and search fields. `slug` is its current address: another than the one asked for means it has moved.',
          content: { 'application/json': { schema: categoryDetailSchema } },
        },
        '400': invalidRequest,
        '404': problem('No such category (`not_found`).'),
      },
    },
  },
  '/store/products': {
    get: {
      operationId: 'listStoreProducts',
      tags: ['store'],
      summary: 'Product cards, filtered and sorted',
      description:
        'With a search or a filter, limited to 300 requests a minute per client IP, together with `GET /store/facets` (429 with `Retry-After`).',
      requestParams: { query: storeProductListQuerySchema },
      responses: {
        '200': {
          description: 'A page of active products in the requested language.',
          content: { 'application/json': { schema: storeProductListSchema } },
        },
        '400': invalidRequest,
        '404': problem('No such category (`not_found`).'),
      },
    },
  },
  '/store/facets': {
    get: {
      operationId: 'getStoreProductFacets',
      tags: ['store'],
      summary: 'Counts for the catalog filters',
      description:
        "Every option of each filter group with how many products it would show: every filter of the query applies except the option's own group. Takes the product list's filters, without paging or sorting. With a search or a filter it counts towards the product list's limit.",
      requestParams: { query: storeProductFacetsQuerySchema },
      responses: {
        '200': {
          description: 'The counts, and the total with every filter.',
          content: { 'application/json': { schema: storeProductFacetsSchema } },
        },
        '400': invalidRequest,
        '404': problem('No such category (`not_found`).'),
      },
    },
  },
  '/store/popular-searches': {
    get: {
      operationId: 'listStorePopularSearches',
      tags: ['store'],
      summary: 'What customers search for most',
      requestParams: { query: storeLocaleQuerySchema },
      responses: {
        '200': {
          description: 'Up to 5 texts, most searched first; empty until there are enough searches.',
          content: { 'application/json': { schema: storePopularSearchesSchema } },
        },
        '400': invalidRequest,
      },
    },
  },
  '/store/sales': {
    get: {
      operationId: 'getStoreSales',
      tags: ['store'],
      summary: 'Whether anything is on sale today',
      responses: {
        '200': {
          description: 'Counts what customers can see, sold out or not.',
          content: { 'application/json': { schema: storeSalesSchema } },
        },
      },
    },
  },
  '/store/product-addresses': {
    get: {
      operationId: 'listStoreProductAddresses',
      tags: ['store'],
      summary: 'The address and languages of every product, for the sitemap',
      responses: {
        '200': {
          description: 'All products customers can see, the newest first; at most 50,000.',
          content: { 'application/json': { schema: storeProductAddressesSchema } },
        },
      },
    },
  },
  '/store/popular-fabrics': {
    get: {
      operationId: 'listStorePopularFabrics',
      tags: ['store'],
      summary: 'Fabrics bought by the most customers',
      requestParams: { query: storeLocaleQuerySchema },
      responses: {
        '200': {
          description:
            'Up to 14 fabrics in stock, bought by the most customers in the last 90 days first; ' +
            'empty until there are enough purchases.',
          content: { 'application/json': { schema: storePopularFabricsSchema } },
        },
        '400': invalidRequest,
      },
    },
  },
  '/store/suggestions': {
    get: {
      operationId: 'getStoreSuggestions',
      tags: ['store'],
      summary: 'Search suggestions while typing',
      description:
        'A few popular searches, categories and products matching the text so far, by the same rules as `q` on the product list.',
      requestParams: { query: storeSuggestionsQuerySchema },
      responses: {
        '200': {
          description: 'The matches; every list is empty when nothing matches.',
          content: { 'application/json': { schema: storeSuggestionsSchema } },
        },
        '400': invalidRequest,
      },
    },
  },
  '/store/products/{slug}': {
    get: {
      operationId: 'getStoreProduct',
      tags: ['store'],
      summary: 'A product page',
      requestParams: { path: storeProductParamsSchema, query: storeLocaleQuerySchema },
      responses: {
        '200': {
          description:
            'The product with its variants, in the requested language. Found by a former address too: `slug` is its current one.',
          content: { 'application/json': { schema: productDetailSchema } },
        },
        '400': invalidRequest,
        '404': problem('No such product, or not on sale (`not_found`).'),
      },
    },
  },
  '/store/products/{slug}/reviews': {
    get: {
      operationId: 'listStoreReviews',
      tags: ['store'],
      summary: 'Reviews of a product',
      description:
        'Those staff allowed, the newest first, with the stars of all of them on every page. Texts come in the language they were written in.',
      requestParams: { path: storeProductParamsSchema, query: storeReviewListQuerySchema },
      responses: {
        '200': {
          description: 'A page of reviews.',
          content: { 'application/json': { schema: storeReviewListSchema } },
        },
        '400': invalidRequest,
        '404': problem('No such product on sale (`not_found`).'),
      },
    },
    post: {
      operationId: 'sendReview',
      tags: ['store'],
      summary: 'Review a product',
      description:
        'Anybody may: with a session, with the `token` of an order, or with an email. Nobody sees the review until staff allow it. It is marked as a proven purchase only when the account or the token has a delivered order with the product, never for a typed email; the answer is the same either way. A newer review takes the place of the same person’s. At most 10 an hour per IP.',
      security: OPTIONAL_SESSION,
      requestParams: { path: storeProductParamsSchema },
      requestBody: { content: { 'application/json': { schema: reviewRequestSchema } } },
      responses: {
        '204': { description: 'Staff will check the review.' },
        '400': badRequest(
          'The request is invalid: `validation_error` lists each field in `errors`, among them `email_required` (no session and no token), `invalid_review_token` (it does not prove a purchase of this product) and `photo_unknown` (send it again).',
        ),
        '401': unauthenticated,
        '404': problem('No such product on sale (`not_found`).'),
        '429': rateLimited,
      },
    },
  },
  '/store/review-photos': {
    post: {
      operationId: 'sendReviewPhoto',
      tags: ['store'],
      summary: 'Send a photo for a review',
      description:
        'The body is the file: JPEG, PNG or WebP, at most 2 MiB and 2000 × 2000 pixels. The answer is a key for the review, which has to follow within a day. At most 30 an hour per IP.',
      requestBody: {
        content: {
          'image/jpeg': { schema: photoFileSchema },
          'image/png': { schema: photoFileSchema },
          'image/webp': { schema: photoFileSchema },
        },
      },
      responses: {
        '201': {
          description: 'The photo is stored where nobody can see it.',
          content: { 'application/json': { schema: uploadedReviewPhotoSchema } },
        },
        '400': badRequest(
          'The file is not such an image (`not_an_image`), or the request is invalid (`validation_error`, `bad_request`).',
        ),
        '404': problem('This shop does not take photos (`photos_off`).'),
        '429': rateLimited,
        '503': problem('Photo storage is not responding (`storage_unavailable`).'),
      },
    },
  },
  '/store/orders/{id}/reviews': {
    get: {
      operationId: 'getOrderReviews',
      tags: ['store'],
      summary: 'What of an order can be reviewed',
      description:
        'For its customer or a guest with its token. Products and a `token` that proves the purchase, once the parcel was handed over; nothing before, and nothing for anybody else’s order.',
      security: OPTIONAL_SESSION,
      requestParams: {
        path: orderParamsSchema,
        query: orderLocaleQuerySchema,
        header: optionalOrderTokenHeader,
      },
      responses: {
        '200': {
          description: 'Products still to review.',
          content: { 'application/json': { schema: orderReviewsSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
      },
    },
  },
  '/store/back-in-stock-requests': {
    post: {
      operationId: 'askForBackInStock',
      tags: ['store'],
      summary: 'Ask for an email when a sold-out variant is back',
      description:
        'One email, about ten minutes after there is enough of it again (one piece, or three metres of fabric), in the language given. The answer is the same when the address waits already. At most 30 an hour per IP and 20 a day per address.',
      requestBody: { content: { 'application/json': { schema: backInStockRequestSchema } } },
      responses: {
        '204': { description: 'The address waits for this variant.' },
        '400': invalidRequest,
        '404': problem('No such variant, or not on sale (`not_found`).'),
        '409': problem('It can be ordered now (`in_stock`).'),
        '429': rateLimited,
      },
    },
  },
  '/store/back-in-stock-requests/stop': {
    post: {
      operationId: 'stopBackInStock',
      tags: ['store'],
      summary: 'Take an address off every waiting list',
      description: 'With the token from the link in the email. Using it again is no error.',
      requestBody: { content: { 'application/json': { schema: stopBackInStockRequestSchema } } },
      responses: {
        '204': { description: 'The address waits for nothing any more.' },
        '400': badRequest(
          'The request is invalid (`validation_error`, `bad_request`), or the link does not work (`invalid_stop_token`).',
        ),
      },
    },
  },
  '/store/delivery/cities': {
    get: {
      operationId: 'searchDeliveryCities',
      tags: ['store'],
      summary: 'Cities with a Nova Poshta pickup point, by name',
      description:
        'Names starting with `q`, ignoring case and apostrophe style; cities with most pickup points first. Read from the shop’s nightly copy of the carrier’s directory. Not paginated: up to `limit` matches.',
      requestParams: { query: storeCitySearchQuerySchema },
      responses: {
        '200': {
          description: 'The best matches.',
          content: { 'application/json': { schema: deliveryCityListSchema } },
        },
        '400': invalidRequest,
      },
    },
  },
  '/store/delivery/points': {
    get: {
      operationId: 'listPickupPoints',
      tags: ['store'],
      summary: 'Pickup points of a city, by number',
      description:
        '`q` matches the start of the point’s number or of any word of its address. `cod=true` leaves out parcel lockers, which do not take cash-on-delivery parcels.',
      requestParams: { query: storePickupPointListQuerySchema },
      responses: {
        '200': {
          description: 'A page of active pickup points.',
          content: { 'application/json': { schema: pickupPointListSchema } },
        },
        '400': invalidRequest,
        '404': problem('No such city, or none with a pickup point (`not_found`).'),
      },
    },
  },
  '/store/cart': {
    get: {
      operationId: 'getCart',
      tags: ['store'],
      summary: 'The caller’s cart',
      description: `${CART_SECURITY_NOTE} Without either, an empty cart; reading never creates one.`,
      security: OPTIONAL_SESSION,
      requestParams: { query: storeLocaleQuerySchema, header: cartTokenHeaderSchema },
      responses: {
        '200': cartResponse('The cart with current prices; empty if there is none yet.'),
        '400': invalidRequest,
      },
    },
  },
  '/store/cart/items': {
    post: {
      operationId: 'addCartItem',
      tags: ['store'],
      summary: 'Add a variant to the cart',
      description: `${CART_SECURITY_NOTE} A guest without a cart gets one, and its token once in \`cartToken\`.`,
      security: OPTIONAL_SESSION,
      requestParams: { query: storeLocaleQuerySchema, header: cartTokenHeaderSchema },
      requestBody: { content: { 'application/json': { schema: addCartItemRequestSchema } } },
      responses: {
        '200': cartResponse('The whole cart after the change.'),
        '400': badRequest(
          'Invalid request (`validation_error`), a fabric length off its minimum or step (`invalid_quantity`), or more than the cart allows (`cart_limit`: 99 of a variant, 100 m of a fabric, 50 lines).',
        ),
        '404': problem('No such variant, or not on sale (`not_found`).'),
        '409': problem('Not enough in stock for that quantity (`insufficient_stock`).'),
      },
    },
  },
  '/store/cart/items/{variantId}': {
    patch: {
      operationId: 'updateCartItem',
      tags: ['store'],
      summary: 'Change a line’s quantity',
      description: CART_SECURITY_NOTE,
      security: OPTIONAL_SESSION,
      requestParams: {
        path: cartItemParamsSchema,
        query: storeLocaleQuerySchema,
        header: cartTokenHeaderSchema,
      },
      requestBody: { content: { 'application/json': { schema: updateCartItemRequestSchema } } },
      responses: {
        '200': cartResponse('The whole cart after the change.'),
        '400': badRequest(
          'Invalid request (`validation_error`), a fabric length off its minimum or step (`invalid_quantity`), or more of a variant than the cart allows (`cart_limit`: 99, or 100 m of a fabric).',
        ),
        '404': problem(
          'The variant is not in the cart, or a raised quantity is for one no longer on sale (`not_found`).',
        ),
        '409': problem('Not enough in stock for that quantity (`insufficient_stock`).'),
      },
    },
    delete: {
      operationId: 'removeCartItem',
      tags: ['store'],
      summary: 'Remove a line',
      description: CART_SECURITY_NOTE,
      security: OPTIONAL_SESSION,
      requestParams: {
        path: cartItemParamsSchema,
        query: storeLocaleQuerySchema,
        header: cartTokenHeaderSchema,
      },
      responses: {
        '200': cartResponse('The whole cart after the change.'),
        '400': invalidRequest,
        '404': problem('The variant is not in the cart (`not_found`).'),
      },
    },
  },
  '/store/cart/samples': {
    post: {
      operationId: 'addCartSample',
      tags: ['store'],
      summary: 'Add a fabric sample to the cart',
      description: `${CART_SECURITY_NOTE} One 10×10 cm sample per variant (ADR 0034): adding it again changes nothing. A guest without a cart gets one, and its token once in \`cartToken\`.`,
      security: OPTIONAL_SESSION,
      requestParams: { query: storeLocaleQuerySchema, header: cartTokenHeaderSchema },
      requestBody: { content: { 'application/json': { schema: addCartSampleRequestSchema } } },
      responses: {
        '200': cartResponse('The whole cart after the change.'),
        '400': badRequest(
          'Invalid request (`validation_error`), or already 10 samples in the cart (`cart_limit`).',
        ),
        '404': problem('No such variant, not on sale, or it has no samples (`not_found`).'),
        '409': problem('The variant is out of stock (`insufficient_stock`).'),
      },
    },
  },
  '/store/cart/samples/{variantId}': {
    delete: {
      operationId: 'removeCartSample',
      tags: ['store'],
      summary: 'Remove a fabric sample',
      description: CART_SECURITY_NOTE,
      security: OPTIONAL_SESSION,
      requestParams: {
        path: cartItemParamsSchema,
        query: storeLocaleQuerySchema,
        header: cartTokenHeaderSchema,
      },
      responses: {
        '200': cartResponse('The whole cart after the change.'),
        '400': invalidRequest,
        '404': problem('No sample of the variant is in the cart (`not_found`).'),
      },
    },
  },
  '/me/cart/merge': {
    post: {
      operationId: 'mergeCart',
      tags: ['auth'],
      summary: 'Move the guest cart into the customer’s cart',
      description:
        'Call right after sign-in with the guest’s `X-Cart-Token`, then forget the token: the guest cart is deleted. Each guest line is added to the customer’s cart; the same variant adds up to at most 99. Every line is kept, even past 50 lines; until the cart is back under 50, adding a new variant answers `cart_limit`. Stock is not checked here; short lines are flagged. Without a valid guest cart nothing changes, so the call is safe to repeat.',
      security: SESSION_SECURITY,
      requestParams: { query: storeLocaleQuerySchema, header: cartTokenHeaderSchema },
      responses: {
        '200': cartResponse('The customer’s cart after the merge.'),
        '400': invalidRequest,
        '401': unauthenticated,
      },
    },
  },
  '/store/orders/{id}/cancel': {
    post: {
      operationId: 'cancelOrder',
      tags: ['orders'],
      summary: 'Cancel an order before it ships',
      description:
        'For an order waiting for its card payment, or a confirmed cash-on-delivery order. The order’s customer (session) or a guest with `X-Order-Token` may call it. Its stock is released and any unpaid payment page is closed. Cancelling an order that is already cancelled answers it as it is.',
      security: OPTIONAL_SESSION,
      requestParams: {
        path: orderParamsSchema,
        query: orderLocaleQuerySchema,
        header: optionalOrderTokenHeader,
      },
      responses: {
        '200': {
          description: 'The order, now cancelled.',
          content: { 'application/json': { schema: orderSchema } },
        },
        '400': invalidRequest,
        '404': problem('No such order, or not the caller’s (`not_found`).'),
        '409': problem(
          'The order has moved on and cannot be cancelled here (`order_not_cancellable`), or a payment is being processed (`payment_in_progress`).',
        ),
      },
    },
  },
  '/store/orders/{id}/switch-to-cod': {
    post: {
      operationId: 'switchOrderToCod',
      tags: ['orders'],
      summary: 'Pay on delivery instead of by card',
      description:
        'For a card order still waiting for its payment. The order’s customer (session) or a guest with `X-Order-Token` may call it. The order becomes a confirmed cash-on-delivery order, keeps its reserved stock, and any unpaid payment page is closed. Switching an order that already pays on delivery answers it as it is.',
      security: OPTIONAL_SESSION,
      requestParams: {
        path: orderParamsSchema,
        query: orderLocaleQuerySchema,
        header: optionalOrderTokenHeader,
      },
      responses: {
        '200': {
          description: 'The order, now paid on delivery.',
          content: { 'application/json': { schema: orderSchema } },
        },
        '400': invalidRequest,
        '404': problem('No such order, or not the caller’s (`not_found`).'),
        '409': problem(
          'The order is no longer waiting for a card payment (`order_not_switchable`), a payment is being processed (`payment_in_progress`), the phone already has the most cash-on-delivery orders on their way (`cod_limit`), the order is of samples alone (`cod_not_available_for_samples`), it goes to a parcel locker (`cod_not_available_at_locker`), or cash on delivery is not available for this order (`cod_unavailable`).',
        ),
      },
    },
  },
  '/store/orders/{id}/payments': {
    post: {
      operationId: 'createPayment',
      tags: ['orders'],
      summary: 'Start paying a card order',
      description:
        'Creates an invoice with the chosen provider and answers with how to reach its payment page. The order’s customer (session) or a guest with `X-Order-Token` may call it. Send a new `Idempotency-Key` per attempt; a repeat returns the same attempt, and after a failure a new try needs a new key. Starting a new attempt retires an earlier unpaid one, and a retired attempt is never handed out again. The payment itself is confirmed only by the provider, never by the customer’s return.',
      security: OPTIONAL_SESSION,
      requestParams: {
        path: orderParamsSchema,
        header: paymentIdempotencyKeyHeaderSchema.extend(optionalOrderTokenHeader.shape),
      },
      requestBody: { content: { 'application/json': { schema: createPaymentRequestSchema } } },
      responses: {
        '201': {
          description: 'The attempt, and how to reach the payment page.',
          content: { 'application/json': { schema: paymentAttemptSchema } },
        },
        '400': badRequest(
          'Invalid request (`validation_error`), or a missing or malformed `Idempotency-Key` (`idempotency_key_required`).',
        ),
        '404': problem('No such order, or not the caller’s (`not_found`).'),
        '409': problem(
          'The order is not waiting for a card payment (`order_not_payable`), its payment window is about to close (`payment_window_closing`), the provider is not offered (`provider_not_enabled`), a payment is already being processed or the attempt for this key is still being created (`payment_in_progress`), or the attempt for this key was retired by a newer attempt, a cancel or a switch to cash on delivery (`attempt_retired`), or the order already had 10 attempts that reached a payment page (`too_many_attempts`).',
        ),
        '422': problem(
          'This `Idempotency-Key` was already used with another provider (`idempotency_key_reused`). Send a new key.',
        ),
        '503': problem(
          'The provider did not answer (`provider_unavailable`); the attempt failed and nothing was charged. Try again with a new `Idempotency-Key` after `Retry-After` seconds, or choose another provider.',
        ),
      },
    },
  },
  '/webhooks/liqpay': {
    post: {
      operationId: 'liqpayWebhook',
      tags: ['webhooks'],
      summary: 'LiqPay payment updates (LiqPay only)',
      description:
        'Called by LiqPay (`server_url`) with a form of `data` and `signature` (SHA3-256). A bad signature, or `data` for another shop’s `public_key`, answers 401 and nothing is stored. A repeat or stale update answers 200 and changes nothing. A successful payment marks the order paid in the same transaction (ADR 0019).',
      requestBody: {
        content: { 'application/x-www-form-urlencoded': { schema: liqpayCallbackSchema } },
      },
      responses: {
        '200': {
          description: 'Recorded (or recognised as a repeat or a stale update).',
          content: { 'application/json': { schema: webhookAckSchema } },
        },
        '400': invalidRequest,
        '401': {
          ...problem('The signature does not check out (`invalid_signature`).'),
          headers: wwwAuthenticate,
        },
      },
    },
  },
  '/webhooks/monobank': {
    post: {
      operationId: 'monobankWebhook',
      tags: ['webhooks'],
      summary: 'monobank invoice updates (monobank only)',
      description:
        'Called by monobank on every invoice status change, signed with `X-Sign` (ECDSA over the raw body). The signature is checked first: a bad or missing one answers 401 and nothing is stored. A signed body without the fields we act on (`invoiceId`, `status`, `amount`, `ccy`, `modifiedDate`) is stored as ignored and answers 200, since a retry would not fix it. A repeat or stale update answers 200 and changes nothing. A successful payment marks the order paid in the same transaction (ADR 0019).',
      requestParams: {
        header: z.object({
          [MONOBANK_SIGNATURE_HEADER]: z
            .string()
            .meta({ description: 'Base64 ECDSA signature of the raw body.' }),
        }),
      },
      requestBody: { content: { 'application/json': { schema: monobankWebhookBodySchema } } },
      responses: {
        '200': {
          description: 'Recorded (or recognised as a repeat or a stale update).',
          content: { 'application/json': { schema: webhookAckSchema } },
        },
        '400': invalidRequest,
        '401': {
          ...problem('The signature does not check out (`invalid_signature`).'),
          headers: wwwAuthenticate,
        },
      },
    },
  },
  '/store/discount-codes/check': {
    post: {
      operationId: 'checkDiscountCode',
      tags: ['checkout'],
      summary: 'What a discount code takes off the caller’s cart',
      description:
        'For the cart of the session or `X-Cart-Token`. For a signed-in customer, "once per customer" is checked by account; a guest learns of an earlier use only when placing the order. Checkout checks every rule again. At most 20 checks a minute per IP.',
      security: OPTIONAL_SESSION,
      requestParams: { header: cartTokenHeaderSchema },
      requestBody: { content: { 'application/json': { schema: discountCheckRequestSchema } } },
      responses: {
        '200': {
          description: 'The code applies: subtotal, discount and the total to confirm at checkout.',
          content: { 'application/json': { schema: discountCheckSchema } },
        },
        '400': badRequest(
          'The request is invalid (`validation_error`, `bad_request`), or the cart is empty (`cart_empty`).',
        ),
        '409': problem(
          'The code cannot be used: unknown or not working now (`discount_code_invalid`), expired (`discount_code_expired`), below its minimum (`discount_code_minimum`, with `minOrder`), used up (`discount_code_exhausted`), already used by the signed-in customer (`discount_code_already_used`), or takes nothing off this cart (`discount_code_not_applicable`).',
        ),
      },
    },
  },
  '/store/checkout/options': {
    get: {
      operationId: 'getCheckoutOptions',
      tags: ['store'],
      summary: 'What checkout can offer: card providers and cash on delivery',
      description:
        'The card providers switched on, in the shop’s order, and whether cash on delivery is offered. The same for every caller, so the storefront may cache it for a few minutes.',
      responses: {
        '200': {
          description: 'The payment options.',
          content: { 'application/json': { schema: checkoutOptionsSchema } },
        },
      },
    },
  },
  '/store/checkout': {
    post: {
      operationId: 'checkout',
      tags: ['store'],
      summary: 'Place an order from the cart',
      description:
        'Turns the caller’s cart (signed-in customer, or the guest in `X-Cart-Token`) into an order: prices from the catalog now, stock reserved, cart cleared, all at once. Card orders then need a payment within 30 minutes. Send a new `Idempotency-Key` per attempt and the same one to retry: a repeat, even one sent while the first is still running, returns the first order and its token. The same key with a different request is refused.',
      security: OPTIONAL_SESSION,
      requestParams: {
        header: cartTokenHeaderSchema.extend(idempotencyKeyHeaderSchema.shape),
      },
      requestBody: { content: { 'application/json': { schema: checkoutRequestSchema } } },
      responses: {
        '201': {
          description: 'The order, placed (or the first one, for a repeated key).',
          content: { 'application/json': { schema: placedOrderSchema } },
        },
        '400': badRequest(
          'Invalid request (`validation_error`, e.g. a phone that is not Ukrainian, or a name not in Ukrainian letters: field code `cyrillic_required`), a missing or malformed `Idempotency-Key` (`idempotency_key_required`), an empty cart (`cart_empty`), a total of zero (`zero_total`), a total too large for one order (`order_too_large`), cash on delivery to a parcel locker (`cod_not_available_at_locker`) or for samples alone (`cod_not_available_for_samples`), or an order above 29,000 UAH to a locker (`order_too_valuable_for_locker`).',
        ),
        '409': cartProblem(
          'A line is short or off sale (`cart_not_ready`, with `variantIds`), stock ran out meanwhile (`insufficient_stock`, with `variantIds`), the total is not the one the customer was shown (`price_changed`, with the current `total`), the cart has more than 10 samples (`too_many_samples`), the pickup point is unknown or closed (`pickup_point_unavailable`), this phone already has 2 cash-on-delivery orders on their way (`cod_limit`), or the caller already has 3 card orders waiting for payment (`too_many_unpaid_orders`), cash on delivery is not available for this order (`cod_unavailable`), card payments are off (`card_payments_unavailable`), or a discount code that does not work (`discount_code_invalid`, `discount_code_expired`, `discount_code_minimum` with `minOrder`, `discount_code_exhausted`, `discount_code_already_used`, `discount_code_not_applicable`).',
        ),
        '429': {
          ...rateLimited,
          description:
            'Too many requests (`rate_limited`), or 30 orders in an hour from this IP by guests and accounts without a confirmed email (`order_limit`): a customer with a confirmed email can still order. Retry after `Retry-After` seconds.',
        },
        '422': problem(
          'This `Idempotency-Key` was already used for a checkout with a different payment method, customer, pickup point or locale (`idempotency_key_reused`). Send a new key.',
        ),
      },
    },
  },
  '/store/orders/{id}': {
    get: {
      operationId: 'getGuestOrder',
      tags: ['orders'],
      summary: 'A guest’s order, opened with its token',
      description:
        'For orders placed without an account, by `X-Order-Token` only: the token returned when the order was placed. Signed-in customers read their orders at `/me/orders/{id}`. (The order actions, cancel, switch to COD and pay, accept either the token or the customer’s session.)',
      requestParams: {
        path: orderParamsSchema,
        query: orderLocaleQuerySchema,
        header: orderTokenHeaderSchema,
      },
      responses: {
        '200': {
          description: 'The order, its items as bought, and its timeline.',
          content: { 'application/json': { schema: orderSchema } },
        },
        '400': invalidRequest,
        '404': problem('No such order, or the token does not open it (`not_found`).'),
      },
    },
  },
  '/admin/categories': {
    get: {
      operationId: 'listCategories',
      tags: ['admin'],
      summary: 'Every category, flat (permission `catalog:read`)',
      security: SESSION_SECURITY,
      responses: {
        '200': {
          description: 'Categories with `parentId` and `sortOrder`, to build the tree.',
          content: { 'application/json': { schema: adminCategoryListSchema } },
        },
        '401': unauthenticated,
        '403': forbidden,
      },
    },
    post: {
      operationId: 'createCategory',
      tags: ['admin'],
      summary: 'Create a category (permission `catalog:write`)',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: createCategoryRequestSchema } } },
      responses: {
        '201': {
          description: 'The new category, version 1.',
          content: { 'application/json': { schema: adminCategorySchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '409': problem(
          'The slug is taken (`slug_taken`) or the parent is already at the deepest level (`category_too_deep`).',
        ),
      },
    },
  },
  '/admin/categories/order': {
    put: {
      operationId: 'orderCategories',
      tags: ['admin'],
      summary: "Put one parent's subcategories in a new order (permission `catalog:write`)",
      description:
        'All or nothing. `ids` are all the subcategories of `parentId` (`null` = the top level), first to last. Each one whose place changes gets a new version.',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: orderCategoriesRequestSchema } } },
      responses: {
        '200': {
          description: 'Every category, as `listCategories`.',
          content: { 'application/json': { schema: adminCategoryListSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '409': problem(
          "`ids` are no longer exactly this parent's subcategories (`categories_changed`): load the list again.",
        ),
      },
    },
  },
  '/admin/categories/{id}': {
    patch: {
      operationId: 'updateCategory',
      tags: ['admin'],
      summary: 'Rename, re-slug, reorder or move a category (permission `catalog:write`)',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: updateCategoryRequestSchema } } },
      responses: {
        '200': {
          description: 'The category with its new version.',
          content: { 'application/json': { schema: adminCategorySchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such category (`not_found`).'),
        '409': problem(
          'Changed since `version` was read (`stale_version`), slug taken (`slug_taken`), a move into its own subtree (`category_cycle`) or below the deepest level (`category_too_deep`).',
        ),
      },
    },
    delete: {
      operationId: 'deleteCategory',
      tags: ['admin'],
      summary: 'Delete an empty category (permission `catalog:write`)',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema, query: versionQuerySchema },
      responses: {
        '204': { description: 'The category is deleted (soft delete).' },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such category (`not_found`).'),
        '409': problem(
          'Changed since `version` was read (`stale_version`), or it still has subcategories or products (`category_not_empty`).',
        ),
      },
    },
  },
  '/admin/categories/{id}/image/uploads': {
    post: {
      operationId: 'createCategoryImageUpload',
      tags: ['admin'],
      summary: 'Get a form to upload a category image to storage (permission `catalog:write`)',
      description:
        'Step 1 of 2, as `createImageUpload`. Send the file with the returned form, then confirm it with `setCategoryImage`.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: imageUploadRequestSchema } } },
      responses: {
        '200': {
          description: 'The upload form, valid until `expiresAt`.',
          content: { 'application/json': { schema: imageUploadSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such category (`not_found`).'),
        '503': storageUnavailable,
      },
    },
  },
  '/admin/categories/{id}/image': {
    put: {
      operationId: 'setCategoryImage',
      tags: ['admin'],
      summary:
        "Use an uploaded image as the category's, replacing any (permission `catalog:write`)",
      description:
        'Step 2 of 2. Checks the stored file (size, type, and that it really is that type of image). The image it replaces is deleted.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: setCategoryImageRequestSchema } } },
      responses: {
        '200': {
          description: 'The category with its new image and version.',
          content: { 'application/json': { schema: adminCategorySchema } },
        },
        '400': badRequest(
          'Invalid body, a key of something else (`foreign_key`), nothing uploaded (`upload_missing`), an upload over an hour old (`upload_expired`), or a file that is not the promised image (`not_an_image`, deleted).',
        ),
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such category (`not_found`).'),
        '409': problem('Changed since `version` was read (`stale_version`).'),
        '503': storageUnavailable,
      },
    },
    delete: {
      operationId: 'removeCategoryImage',
      tags: ['admin'],
      summary: "Remove the category's own image (permission `catalog:write`)",
      description:
        "Customers then see its newest product's image. Nothing changes when it has none of its own.",
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema, query: versionQuerySchema },
      responses: {
        '200': {
          description: 'The category without an image, with its version.',
          content: { 'application/json': { schema: adminCategorySchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such category (`not_found`).'),
        '409': problem('Changed since `version` was read (`stale_version`).'),
      },
    },
  },
  '/admin/searches': {
    get: {
      operationId: 'getAdminSearches',
      tags: ['admin'],
      summary: 'Popular searches with counts, and the hidden ones (permission `catalog:read`)',
      security: SESSION_SECURITY,
      responses: {
        '200': {
          description: "The last 30 days' popular searches, and what staff have hidden.",
          content: { 'application/json': { schema: adminSearchesSchema } },
        },
        '401': unauthenticated,
        '403': forbidden,
      },
    },
  },
  '/admin/searches/hidden': {
    post: {
      operationId: 'hideSearch',
      tags: ['admin'],
      summary: 'Hide a search from customers (permission `catalog:write`)',
      description: 'In every language and any letter case. Hiding it again changes nothing.',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: hideSearchRequestSchema } } },
      responses: {
        '200': {
          description: 'The hidden search.',
          content: { 'application/json': { schema: adminHiddenSearchSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
      },
    },
  },
  '/admin/searches/hidden/{id}': {
    delete: {
      operationId: 'showSearch',
      tags: ['admin'],
      summary: 'Let customers see a hidden search again (permission `catalog:write`)',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      responses: {
        '204': { description: 'No longer hidden.' },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('Not hidden (`not_found`).'),
      },
    },
  },
  '/admin/cod-blocks': {
    get: {
      operationId: 'listCodBlocks',
      tags: ['admin'],
      summary: 'Cash-on-delivery blocks, newest first (permission `orders:write`)',
      security: SESSION_SECURITY,
      requestParams: { query: adminCodBlockListQuerySchema },
      responses: {
        '200': {
          description: 'A page of blocks; `phone` in any Ukrainian spelling, `active` filters.',
          content: { 'application/json': { schema: adminCodBlockListSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
      },
    },
    post: {
      operationId: 'createCodBlock',
      tags: ['admin'],
      summary: 'Block cash on delivery for a phone or an account (permission `orders:write`)',
      description:
        'Checkout and switching an order to cash on delivery then answer 409 `cod_unavailable` for that phone or account (also for a guest’s order with the account’s email), which does not tell the customer about the block; card payment still works. Orders already open are left as they are.',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: createCodBlockRequestSchema } } },
      responses: {
        '201': {
          description: 'The block.',
          content: { 'application/json': { schema: adminCodBlockSchema } },
        },
        '400': badRequest(
          'The request is invalid (`validation_error`, with `invalid_phone` or `unknown_user`), or neither or both of `phone` and `userId` were given.',
        ),
        '401': unauthenticated,
        '403': forbidden,
        '409': problem('This phone or account is already blocked (`cod_block_exists`).'),
      },
    },
  },
  '/admin/cod-blocks/{id}': {
    delete: {
      operationId: 'liftCodBlock',
      tags: ['admin'],
      summary: 'Lift a cash-on-delivery block, keeping its record (permission `orders:write`)',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      responses: {
        '200': {
          description: 'The block, lifted. Lifting it again changes nothing.',
          content: { 'application/json': { schema: adminCodBlockSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such block (`not_found`).'),
      },
    },
  },
  '/admin/contact-links': {
    get: {
      operationId: 'getContactLinks',
      tags: ['admin'],
      summary: 'Social media and messenger links, hidden ones too (permission `settings:write`)',
      security: SESSION_SECURITY,
      responses: {
        '200': {
          description: 'The list, in the order customers see.',
          content: { 'application/json': { schema: adminContactLinksSchema } },
        },
        '401': unauthenticated,
        '403': forbidden,
      },
    },
    put: {
      operationId: 'saveContactLinks',
      tags: ['admin'],
      summary: 'Save the whole list of links (permission `settings:write`)',
      description:
        'Each network at most once. Social media: an `https` address on the network’s own site. Telegram: a username. Viber: a Ukrainian phone number. Values are stored in one form, e.g. a username without `@`.',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: saveContactLinksRequestSchema } } },
      responses: {
        '200': {
          description: 'The list as stored. The same list again changes nothing.',
          content: { 'application/json': { schema: adminContactLinksSchema } },
        },
        '400': badRequest(
          'The request is invalid (`validation_error`); a value that is not of its network with `invalid_link`, `invalid_username` or `invalid_phone`.',
        ),
        '401': unauthenticated,
        '403': forbidden,
        '409': problem('Changed since `version` was read (`stale_version`).'),
      },
    },
  },
  '/admin/languages': {
    get: {
      operationId: 'getLanguages',
      tags: ['admin'],
      summary: 'The languages of the shop that are turned off (permission `settings:write`)',
      security: SESSION_SECURITY,
      responses: {
        '200': {
          description: 'Those that are off; none before the first save.',
          content: { 'application/json': { schema: adminLanguagesSchema } },
        },
        '401': unauthenticated,
        '403': forbidden,
      },
    },
    put: {
      operationId: 'saveLanguages',
      tags: ['admin'],
      summary: 'Turn languages of the shop on and off (permission `settings:write`)',
      description:
        'All that are off, any but Ukrainian. Their pages lead to the Ukrainian ones. Orders, accounts and emails keep their language.',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: saveLanguagesRequestSchema } } },
      responses: {
        '200': {
          description: 'As stored. The same again changes nothing.',
          content: { 'application/json': { schema: adminLanguagesSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '409': problem('Changed since `version` was read (`stale_version`).'),
      },
    },
  },
  '/admin/home-page': {
    get: {
      operationId: 'getHomePage',
      tags: ['admin'],
      summary: 'The texts of the front page (permission `settings:write`)',
      security: SESSION_SECURITY,
      responses: {
        '200': {
          description: 'In every language; the start texts before the first save.',
          content: { 'application/json': { schema: adminHomePageSchema } },
        },
        '401': unauthenticated,
        '403': forbidden,
        '503': startTextsUnavailable,
      },
    },
    put: {
      operationId: 'saveHomePage',
      tags: ['admin'],
      summary: 'Save the texts of the front page (permission `settings:write`)',
      description:
        'Every save is a new version. A translation left as it was while the Ukrainian text changed is `outdated`, unless `checked` names it. Customers see the change at once.',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: saveHomePageRequestSchema } } },
      responses: {
        '200': {
          description: 'As stored. The same again changes nothing.',
          content: { 'application/json': { schema: adminHomePageSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '409': problem('Changed since `version` was read (`stale_version`).'),
        '503': startTextsUnavailable,
      },
    },
  },
  '/admin/pages/{page}': {
    get: {
      operationId: 'getTextPage',
      tags: ['admin'],
      summary: 'A page of the footer (permission `settings:write`)',
      security: SESSION_SECURITY,
      requestParams: { path: textPageParamsSchema },
      responses: {
        '200': {
          description: 'In every language; the start text before the first save.',
          content: { 'application/json': { schema: adminTextPageSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '503': startTextsUnavailable,
      },
    },
    put: {
      operationId: 'saveTextPage',
      tags: ['admin'],
      summary: 'Save a page of the footer (permission `settings:write`)',
      description:
        'Every save is a new version. A translation left as it was while the Ukrainian text changed is `outdated`, unless `checked` names it. Customers see the change at once. The seller’s details are written as `{{sellerName}}`.',
      security: SESSION_SECURITY,
      requestParams: { path: textPageParamsSchema },
      requestBody: { content: { 'application/json': { schema: saveTextPageRequestSchema } } },
      responses: {
        '200': {
          description: 'As stored. The same again changes nothing.',
          content: { 'application/json': { schema: adminTextPageSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '409': problem('Changed since `version` was read (`stale_version`).'),
        '503': startTextsUnavailable,
      },
    },
  },
  '/admin/page-versions/{page}': {
    get: {
      operationId: 'listPageVersions',
      tags: ['admin'],
      summary: 'Earlier versions of a page (permission `settings:write`)',
      security: SESSION_SECURITY,
      requestParams: { path: editedPageParamsSchema },
      responses: {
        '200': {
          description: 'The latest 100, newest first; none before the first save.',
          content: { 'application/json': { schema: pageVersionListSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
      },
    },
  },
  '/admin/page-versions/{page}/{version}': {
    get: {
      operationId: 'getPageVersion',
      tags: ['admin'],
      summary: 'One version of a page (permission `settings:write`)',
      security: SESSION_SECURITY,
      requestParams: { path: pageVersionParamsSchema },
      responses: {
        '200': {
          description: 'All its texts.',
          content: { 'application/json': { schema: pageVersionDetailSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such version (`not_found`).'),
      },
    },
  },
  '/admin/page-versions/{page}/restore': {
    post: {
      operationId: 'restorePageVersion',
      tags: ['admin'],
      summary: 'Bring an earlier version of a page back (permission `settings:write`)',
      security: SESSION_SECURITY,
      requestParams: { path: editedPageParamsSchema },
      requestBody: { content: { 'application/json': { schema: restorePageRequestSchema } } },
      responses: {
        '200': {
          description: 'It is a new version now.',
          content: { 'application/json': { schema: restoredPageSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such version (`not_found`).'),
        '409': problem('Changed since `version` was read (`stale_version`).'),
      },
    },
  },
  '/admin/contact-details': {
    get: {
      operationId: 'getContactDetails',
      tags: ['admin'],
      summary: 'The shop’s phone, email and opening hours (permission `settings:write`)',
      security: SESSION_SECURITY,
      responses: {
        '200': {
          description: 'Those of the server before the first save.',
          content: { 'application/json': { schema: adminContactDetailsSchema } },
        },
        '401': unauthenticated,
        '403': forbidden,
        '503': startTextsUnavailable,
      },
    },
    put: {
      operationId: 'saveContactDetails',
      tags: ['admin'],
      summary: 'Save the shop’s phone, email and opening hours (permission `settings:write`)',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: saveContactDetailsRequestSchema } } },
      responses: {
        '200': {
          description: 'As stored. The same again changes nothing.',
          content: { 'application/json': { schema: adminContactDetailsSchema } },
        },
        '400': badRequest('Invalid body; a phone that is not Ukrainian with `invalid_phone`.'),
        '401': unauthenticated,
        '403': forbidden,
        '409': problem('Changed since `version` was read (`stale_version`).'),
      },
    },
  },
  '/admin/info-line': {
    get: {
      operationId: 'getInfoLine',
      tags: ['admin'],
      summary: 'The line of information above the shop’s header (permission `settings:write`)',
      security: SESSION_SECURITY,
      responses: {
        '200': {
          description: 'Off and empty before the first save.',
          content: { 'application/json': { schema: adminInfoLineSchema } },
        },
        '401': unauthenticated,
        '403': forbidden,
      },
    },
    put: {
      operationId: 'saveInfoLine',
      tags: ['admin'],
      summary: 'Save the line of information (permission `settings:write`)',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: saveInfoLineRequestSchema } } },
      responses: {
        '200': {
          description: 'As stored. The same again changes nothing.',
          content: { 'application/json': { schema: adminInfoLineSchema } },
        },
        '400': badRequest('Invalid body; a link to another site with `not_shop_page`.'),
        '401': unauthenticated,
        '403': forbidden,
        '409': problem('Changed since `version` was read (`stale_version`).'),
      },
    },
  },
  '/admin/discount-codes': {
    get: {
      operationId: 'listDiscountCodes',
      tags: ['admin'],
      summary: 'Discount codes, newest first (permission `discounts:write`)',
      security: SESSION_SECURITY,
      requestParams: { query: adminDiscountCodeListQuerySchema },
      responses: {
        '200': {
          description: 'A page of codes; `q` matches part of the code, `active` filters.',
          content: { 'application/json': { schema: adminDiscountCodeListSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
      },
    },
    post: {
      operationId: 'createDiscountCode',
      tags: ['admin'],
      summary: 'Create a discount code (permission `discounts:write`)',
      description:
        'A fixed amount or a percent off the subtotal; the code is case-insensitive and stored upper-cased.',
      security: SESSION_SECURITY,
      requestBody: {
        content: { 'application/json': { schema: createDiscountCodeRequestSchema } },
      },
      responses: {
        '201': {
          description: 'The new code.',
          content: { 'application/json': { schema: adminDiscountCodeSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '409': problem('A code with this text already exists (`discount_code_taken`).'),
      },
    },
  },
  '/admin/discount-codes/{id}': {
    get: {
      operationId: 'getDiscountCode',
      tags: ['admin'],
      summary: 'One discount code (permission `discounts:write`)',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      responses: {
        '200': {
          description: 'The code, with its uses so far.',
          content: { 'application/json': { schema: adminDiscountCodeSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such code (`not_found`).'),
      },
    },
    patch: {
      operationId: 'updateDiscountCode',
      tags: ['admin'],
      summary:
        'Change a discount code’s rules, or activate or deactivate it (permission `discounts:write`)',
      description:
        'Dates, limits, the note and `active` can always change; the value only before any order took the code (`used`).',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: {
        content: { 'application/json': { schema: updateDiscountCodeRequestSchema } },
      },
      responses: {
        '200': {
          description: 'The code with its new version.',
          content: { 'application/json': { schema: adminDiscountCodeSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such code (`not_found`).'),
        '409': problem(
          'Changed since `version` was read (`stale_version`), the value of a used code (`discount_code_used`), or an end before the start (`invalid_discount_window`).',
        ),
      },
    },
    delete: {
      operationId: 'deleteDiscountCode',
      tags: ['admin'],
      summary: 'Delete a discount code no order ever took (permission `discounts:write`)',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema, query: versionQuerySchema },
      responses: {
        '204': { description: 'The code is deleted.' },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such code (`not_found`).'),
        '409': problem(
          'Changed since `version` was read (`stale_version`), or it has been used (`discount_code_used`): deactivate it instead.',
        ),
      },
    },
  },
  '/admin/products': {
    get: {
      operationId: 'listProducts',
      tags: ['admin'],
      summary: 'Products, newest first (permission `catalog:read`)',
      security: SESSION_SECURITY,
      requestParams: { query: adminProductListQuerySchema },
      responses: {
        '200': {
          description: 'A page of products.',
          content: { 'application/json': { schema: adminProductListSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
      },
    },
    post: {
      operationId: 'createProduct',
      tags: ['admin'],
      summary: 'Create a product with its variants (permission `catalog:write`)',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: createProductRequestSchema } } },
      responses: {
        '201': {
          description: 'The new product, version 1, with its variants.',
          content: { 'application/json': { schema: adminProductSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '409': problem(
          'Slug taken (`slug_taken`), SKU taken (`sku_taken`), or two variants with the same attributes (`duplicate_variant`).',
        ),
      },
    },
  },
  '/admin/products/bulk/preview': {
    post: {
      operationId: 'previewBulkProducts',
      tags: ['admin'],
      summary: 'What a change to many products would do (permission `catalog:write`)',
      description:
        'Saves nothing. Up to 200 products, by their IDs or by the list’s filter, newest first. New prices are rounded to a whole hryvnia, except a fixed one. A product that cannot take the change has a `problem`; one deleted meanwhile is left out.',
      security: SESSION_SECURITY,
      requestBody: {
        content: { 'application/json': { schema: bulkProductPreviewRequestSchema } },
      },
      responses: {
        '200': {
          description: 'Each product with its old and new values.',
          content: { 'application/json': { schema: bulkProductPreviewSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '409': problem(
          'The filter finds more products than `limit` (`too_many_products`), or the last day of the sale is in the past (`sale_over`).',
        ),
      },
    },
  },
  '/admin/products/bulk': {
    post: {
      operationId: 'saveBulkProducts',
      tags: ['admin'],
      summary: 'Save new values for many products (permission `catalog:write`)',
      description:
        'The values of the preview, with its versions. Each product is saved on its own, as by a single edit: one that is refused does not stop the others. To take a bulk edit back, send the old values with the versions of its answer.',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: bulkProductRequestSchema } } },
      responses: {
        '200': {
          description: 'One result per product, in the request’s order.',
          content: { 'application/json': { schema: bulkProductResponseSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
      },
    },
  },
  '/admin/products/{id}': {
    get: {
      operationId: 'getProduct',
      tags: ['admin'],
      summary: 'A product with its variants (permission `catalog:read`)',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      responses: {
        '200': {
          description: 'The product.',
          content: { 'application/json': { schema: adminProductSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such product (`not_found`).'),
      },
    },
    patch: {
      operationId: 'updateProduct',
      tags: ['admin'],
      summary: 'Edit a product (permission `catalog:write`)',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: updateProductRequestSchema } } },
      responses: {
        '200': {
          description: 'The product with its new version.',
          content: { 'application/json': { schema: adminProductSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such product (`not_found`).'),
        '409': problem(
          'Changed since `version` was read (`stale_version`), or slug taken (`slug_taken`).',
        ),
      },
    },
    delete: {
      operationId: 'deleteProduct',
      tags: ['admin'],
      summary: 'Delete a product and its variants (permission `catalog:write`)',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema, query: versionQuerySchema },
      responses: {
        '204': { description: 'Deleted (soft delete).' },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such product (`not_found`).'),
        '409': problem('Changed since `version` was read (`stale_version`).'),
      },
    },
  },
  '/admin/products/{id}/variants': {
    post: {
      operationId: 'createVariant',
      tags: ['admin'],
      summary: 'Add a variant to a product (permission `catalog:write`)',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: variantInputSchema } } },
      responses: {
        '201': {
          description: 'The new variant, version 1.',
          content: { 'application/json': { schema: adminVariantSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such product (`not_found`).'),
        '409': problem(
          'SKU taken (`sku_taken`) or same attributes as another variant (`duplicate_variant`).',
        ),
      },
    },
  },
  '/admin/products/{id}/images/uploads': {
    post: {
      operationId: 'createImageUpload',
      tags: ['admin'],
      summary: 'Get a form to upload an image to storage (permission `catalog:write`)',
      description:
        'Step 1 of 2. Send the file with the returned form straight to storage, then add it with `addImage`. Storage refuses other types, files over `maxBytes`, and expired forms.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: imageUploadRequestSchema } } },
      responses: {
        '200': {
          description: 'The upload form, valid until `expiresAt`.',
          content: { 'application/json': { schema: imageUploadSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such product (`not_found`).'),
        '503': storageUnavailable,
      },
    },
  },
  '/admin/products/{id}/images': {
    post: {
      operationId: 'addImage',
      tags: ['admin'],
      summary: 'Add an uploaded image to a product, last (permission `catalog:write`)',
      description:
        'Step 2 of 2. Checks the stored file (size, type, and that it really is that type of image) and records it.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: addImageRequestSchema } } },
      responses: {
        '201': {
          description: 'The new image, version 1.',
          content: { 'application/json': { schema: adminProductImageSchema } },
        },
        '400': badRequest(
          'Invalid body, a key of another product (`foreign_key`), nothing uploaded (`upload_missing`), an upload over an hour old (`upload_expired`), a file that is not the promised image (`not_an_image`, deleted), or a variant of another product (`unknown_variant`).',
        ),
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such product (`not_found`).'),
        '409': problem('This upload was already added (`image_exists`).'),
        '503': storageUnavailable,
      },
    },
  },
  '/admin/details-templates': {
    get: {
      operationId: 'listDetailsTemplates',
      tags: ['admin'],
      summary: 'Templates for product details, by name (permission `catalog:read`)',
      security: SESSION_SECURITY,
      responses: {
        '200': {
          description: 'Every template: names of extra rows, without values.',
          content: { 'application/json': { schema: detailsTemplateListSchema } },
        },
        '401': unauthenticated,
        '403': forbidden,
      },
    },
    post: {
      operationId: 'createDetailsTemplate',
      tags: ['admin'],
      summary: 'Create a template for product details (permission `catalog:write`)',
      security: SESSION_SECURITY,
      requestBody: {
        content: { 'application/json': { schema: createDetailsTemplateRequestSchema } },
      },
      responses: {
        '201': {
          description: 'The new template, version 1.',
          content: { 'application/json': { schema: detailsTemplateSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '409': problem('Another template has this name (`details_template_taken`).'),
      },
    },
  },
  '/admin/details-templates/{id}': {
    patch: {
      operationId: 'updateDetailsTemplate',
      tags: ['admin'],
      summary: 'Change a template for product details (permission `catalog:write`)',
      description: 'No product changes: a template only starts a form.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: {
        content: { 'application/json': { schema: updateDetailsTemplateRequestSchema } },
      },
      responses: {
        '200': {
          description: 'The template, with its new version if anything changed.',
          content: { 'application/json': { schema: detailsTemplateSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such template (`not_found`).'),
        '409': problem(
          'Changed since `version` was read (`stale_version`), or another template has this name (`details_template_taken`).',
        ),
      },
    },
    delete: {
      operationId: 'deleteDetailsTemplate',
      tags: ['admin'],
      summary: 'Delete a template for product details (permission `catalog:write`)',
      description: 'No product changes.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema, query: versionQuerySchema },
      responses: {
        '204': { description: 'The template is gone.' },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such template (`not_found`).'),
        '409': problem('Changed since `version` was read (`stale_version`).'),
      },
    },
  },
  '/admin/text-images/uploads': {
    post: {
      operationId: 'createTextImageUpload',
      tags: ['admin'],
      summary: 'Get a form to upload an image for a text (permission `catalog:write`)',
      description:
        'Step 1 of 2, as `createImageUpload`, for an image inside a category or product text. Files over 1 MiB are refused.',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: imageUploadRequestSchema } } },
      responses: {
        '200': {
          description: 'The upload form, valid until `expiresAt`.',
          content: { 'application/json': { schema: imageUploadSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '503': storageUnavailable,
      },
    },
  },
  '/admin/text-images': {
    post: {
      operationId: 'addTextImage',
      tags: ['admin'],
      summary: 'Confirm an uploaded image for a text (permission `catalog:write`)',
      description:
        'Step 2 of 2. Checks the stored file and returns the key to write in a text as `![description](key)`. An image no saved text shows is removed after a day.',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: addTextImageRequestSchema } } },
      responses: {
        '201': {
          description: 'The image, ready to be shown.',
          content: { 'application/json': { schema: textImageSchema } },
        },
        '400': badRequest(
          'Invalid body, nothing uploaded (`upload_missing`), an upload over an hour old (`upload_expired`), or a file that is not the promised image (`not_an_image`, deleted).',
        ),
        '401': unauthenticated,
        '403': forbidden,
        '503': storageUnavailable,
      },
    },
  },
  '/admin/products/{id}/images/order': {
    put: {
      operationId: 'orderImages',
      tags: ['admin'],
      summary: "Put a product's images in a new order (permission `catalog:write`)",
      description:
        "All or nothing. `ids` are all the product's images, first to last; the first is its card. Versions stay: a new order does not refuse an edit of an image's text or variant.",
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: orderImagesRequestSchema } } },
      responses: {
        '200': {
          description: 'The images in their new order.',
          content: { 'application/json': { schema: adminProductImageListSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such product (`not_found`).'),
        '409': problem(
          "`ids` are no longer exactly the product's images (`images_changed`): load the product again.",
        ),
      },
    },
  },
  '/admin/product-images/{id}': {
    patch: {
      operationId: 'updateImage',
      tags: ['admin'],
      summary: "Edit an image's alt text, variant or order (permission `catalog:write`)",
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: updateImageRequestSchema } } },
      responses: {
        '200': {
          description: 'The image with its new version.',
          content: { 'application/json': { schema: adminProductImageSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such image (`not_found`).'),
        '409': problem('Changed since `version` was read (`stale_version`).'),
      },
    },
    delete: {
      operationId: 'deleteImage',
      tags: ['admin'],
      summary: 'Delete an image and its file (permission `catalog:write`)',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema, query: versionQuerySchema },
      responses: {
        '204': { description: 'Deleted.' },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such image (`not_found`).'),
        '409': problem('Changed since `version` was read (`stale_version`).'),
      },
    },
  },
  '/admin/variants/{id}/stock': {
    get: {
      operationId: 'getVariantStock',
      tags: ['admin'],
      summary: "A variant's stock (permission `inventory:read`)",
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      responses: {
        '200': {
          description: 'On hand, reserved and available.',
          content: { 'application/json': { schema: variantStockSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such variant (`not_found`).'),
      },
    },
    put: {
      operationId: 'setVariantStock',
      tags: ['admin'],
      summary: 'Set how much is free to sell (permission `inventory:write`)',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: setStockRequestSchema } } },
      responses: {
        '200': {
          description: 'The stock after the change.',
          content: { 'application/json': { schema: variantStockSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such variant (`not_found`).'),
        '409': problem(
          'The stock changed since `version` (`stock_changed`, with `currentVersion`).',
        ),
      },
    },
  },
  '/admin/variants/{id}': {
    patch: {
      operationId: 'updateVariant',
      tags: ['admin'],
      summary: "Edit a variant's SKU, price or attributes (permission `catalog:write`)",
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: updateVariantRequestSchema } } },
      responses: {
        '200': {
          description: 'The variant with its new version.',
          content: { 'application/json': { schema: adminVariantSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such variant (`not_found`).'),
        '409': problem(
          'Changed since `version` was read (`stale_version`), SKU taken (`sku_taken`), or same attributes as another variant (`duplicate_variant`).',
        ),
      },
    },
    delete: {
      operationId: 'deleteVariant',
      tags: ['admin'],
      summary: 'Delete a variant (permission `catalog:write`)',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema, query: versionQuerySchema },
      responses: {
        '204': { description: 'Deleted (soft delete).' },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such variant (`not_found`).'),
        '409': problem(
          "Changed since `version` was read (`stale_version`), or it is the product's last variant (`last_variant`).",
        ),
      },
    },
  },
  '/admin/attention': {
    get: {
      operationId: 'listAttention',
      tags: ['admin'],
      summary: 'Everything that waits for a person (permission `orders:read`)',
      description:
        'Refused refunds, bank transfers to send, failed receipts and waybills to look at, the longest waiting first. An order is listed once for each problem.',
      security: SESSION_SECURITY,
      requestParams: { query: paginationQuerySchema },
      responses: {
        '200': {
          description: 'A page of problems.',
          content: { 'application/json': { schema: attentionListSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
      },
    },
  },
  '/admin/overview': {
    get: {
      operationId: 'getAdminOverview',
      tags: ['admin'],
      summary: 'What needs a person now (permission `orders:read`)',
      description: "Today's sales are included only with permission `reports:read`.",
      security: SESSION_SECURITY,
      responses: {
        '200': {
          description: 'Counts of orders to work on, and stock that is running out.',
          content: { 'application/json': { schema: adminOverviewSchema } },
        },
        '401': unauthenticated,
        '403': forbidden,
      },
    },
  },
  '/admin/assistant': {
    get: {
      operationId: 'getAssistantStatus',
      tags: ['admin'],
      summary: "Whether the staff's helper is set up (permission `assistant:use`)",
      security: SESSION_SECURITY,
      responses: {
        '200': {
          description:
            '`available`: false without an Anthropic API key. `requests`: whether this person can send requests to the developer.',
          content: { 'application/json': { schema: assistantStatusSchema } },
        },
        '401': unauthenticated,
        '403': forbidden,
      },
    },
  },
  '/admin/assistant/questions': {
    post: {
      operationId: 'askAssistant',
      tags: ['admin'],
      summary: "Ask the staff's helper (permission `assistant:use`)",
      description:
        'Answers from the staff guide, in Ukrainian. `messages` is the whole conversation, ending with the question: the shop keeps none of it. At most 30 questions an hour for each person. The answer is streamed as `application/x-ndjson`, one `AssistantEvent` a line: `{"type":"text","text":"…"}` for each piece, perhaps one `{"type":"draft","draft":{…}}` with a request to the developer for an administrator to check and send, then one `{"type":"end","reason":"…"}` with `complete`, `cut_off`, `refused` or `unavailable`. An answer without its `end` line was interrupted.',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: assistantQuestionSchema } } },
      responses: {
        '200': {
          description: 'The answer, as it is written.',
          content: { 'application/x-ndjson': { schema: assistantAnswerSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '429': rateLimited,
        '503': problem('The helper is not set up (`assistant_not_configured`).'),
      },
    },
  },
  '/admin/assistant/product-texts': {
    post: {
      operationId: 'suggestProductText',
      tags: ['admin'],
      summary: 'Suggest a text for a product (permission `catalog:write`)',
      description:
        'Writes, improves or shortens the Ukrainian description, or translates the name and the description into English or Russian, only from what is sent. Nothing is saved. At most 30 an hour for each person. Takes up to a minute.',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: productTextRequestSchema } } },
      responses: {
        '200': {
          description: 'The suggested text.',
          content: { 'application/json': { schema: productTextSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '422': problem(
          'The model declined (`text_refused`), or the text is too long for it (`text_too_long`).',
        ),
        '429': rateLimited,
        '503': problem(
          'The helper is not set up (`assistant_not_configured`) or did not answer (`assistant_unavailable`).',
        ),
      },
    },
  },
  '/admin/assistant/requests': {
    post: {
      operationId: 'sendRequestToDeveloper',
      tags: ['admin'],
      summary: 'Send a request to the developer (permission `requests:send`)',
      description:
        'Creates an issue in the GitHub repository from the settings, from a draft the administrator has checked. At most 10 a day for each administrator. Sending twice creates two issues.',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: sendRequestSchema } } },
      responses: {
        '201': {
          description: 'The created issue.',
          content: { 'application/json': { schema: sentRequestSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '429': rateLimited,
        '503': problem(
          'Requests are not set up (`requests_not_configured`), GitHub refused it (`request_not_sent`), or GitHub did not answer, so it may have been created (`request_maybe_sent`).',
        ),
      },
    },
  },
  '/admin/reports/sales': {
    get: {
      operationId: 'getSalesReport',
      tags: ['admin'],
      summary: 'Sales by day and the best-selling products (permission `reports:read`)',
      security: SESSION_SECURITY,
      requestParams: { query: salesReportQuerySchema },
      responses: {
        '200': {
          description: 'The period day by day, its total, and up to 20 products.',
          content: { 'application/json': { schema: salesReportSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
      },
    },
  },
  '/admin/orders': {
    get: {
      operationId: 'listAdminOrders',
      tags: ['admin'],
      summary: 'Orders, newest first (permission `orders:read`)',
      description:
        '`q` finds an order by its exact number, by phone (any Ukrainian spelling), or by exact email.',
      security: SESSION_SECURITY,
      requestParams: { query: adminOrderListQuerySchema },
      responses: {
        '200': {
          description: 'A page of orders.',
          content: { 'application/json': { schema: adminOrderListSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
      },
    },
  },
  '/admin/orders/{id}': {
    get: {
      operationId: 'getAdminOrder',
      tags: ['admin'],
      summary: 'An order with its customer, payments and history (permission `orders:read`)',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      responses: {
        '200': {
          description: 'The order as staff see it.',
          content: { 'application/json': { schema: adminOrderSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such order (`not_found`).'),
      },
    },
  },
  '/admin/orders/{id}/fulfilment': {
    post: {
      operationId: 'startOrderFulfilment',
      tags: ['admin'],
      summary: 'Start packing an order (permission `orders:write`)',
      description:
        'A paid card order or a confirmed COD order moves to `fulfilling`. Repeating it on a `fulfilling` order changes nothing.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      responses: {
        '200': {
          description: 'The order, now `fulfilling`.',
          content: { 'application/json': { schema: adminOrderSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such order (`not_found`).'),
        '409': problem('The order is in no state to start fulfilment (`order_not_fulfillable`).'),
      },
    },
  },
  '/admin/orders/{id}/delivery': {
    patch: {
      operationId: 'changeAdminOrderDelivery',
      tags: ['admin'],
      summary: 'Correct the pickup point, phone or name of an order (permission `orders:write`)',
      description:
        'For an order not sent yet and without a waybill (delete the waybill first). Send only what changes. The names, the phone and the pickup point follow the rules of checkout. The customer is not told. Values the order already has change nothing.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: changeDeliveryRequestSchema } } },
      responses: {
        '200': {
          description: 'The order with its new delivery.',
          content: { 'application/json': { schema: adminOrderSchema } },
        },
        '400': badRequest(
          'The request is not valid (`validation_error`; `cyrillic_required` and `invalid_phone` name the field), the order is cash on delivery and the point a locker (`cod_not_available_at_locker`), or it is worth more than a locker takes (`order_too_valuable_for_locker`).',
        ),
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such order (`not_found`).'),
        '409': problem(
          'The order has a waybill (`shipment_exists`), was sent, cancelled or refunded (`delivery_not_changeable`), or the pickup point is closed or unknown (`pickup_point_unavailable`).',
        ),
      },
    },
  },
  '/admin/orders/{id}/notes': {
    post: {
      operationId: 'addOrderStaffNote',
      tags: ['admin'],
      summary: 'Write a note for colleagues about an order (permission `orders:write`)',
      description:
        'Customers never see it. It cannot be changed, only deleted by its author. Each request adds a note.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: addStaffNoteRequestSchema } } },
      responses: {
        '201': {
          description: 'The order with the note.',
          content: { 'application/json': { schema: adminOrderSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such order (`not_found`).'),
      },
    },
  },
  '/admin/orders/{id}/notes/{noteId}': {
    delete: {
      operationId: 'deleteOrderStaffNote',
      tags: ['admin'],
      summary: 'Delete a note of your own (permission `orders:write`)',
      description:
        'The text is gone for good; who wrote it and when stays. Deleting it again changes nothing.',
      security: SESSION_SECURITY,
      requestParams: { path: staffNoteParamsSchema },
      responses: {
        '200': {
          description: 'The order, the note without its text.',
          content: { 'application/json': { schema: adminOrderSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': problem(
          'You may not work on orders (`forbidden`), or a colleague wrote the note (`staff_note_not_yours`).',
        ),
        '404': problem('No such order or note (`not_found`).'),
      },
    },
  },
  '/admin/orders/{id}/cancel': {
    post: {
      operationId: 'cancelAdminOrder',
      tags: ['admin'],
      summary: 'Cancel an order (permission `orders:write`)',
      description:
        'An unpaid order, or a COD order being packed: cancelled, stock released, open card payment pages closed. The reason is shown on the order. Repeating it on a cancelled order changes nothing.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: cancelOrderRequestSchema } } },
      responses: {
        '200': {
          description:
            'The order, now `cancelled`; a paid order (or a card order in `fulfilling`) is now `refund_pending`, and its payment is refunded in full by a queued job.',
          content: { 'application/json': { schema: adminOrderSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such order (`not_found`).'),
        '409': problem(
          'The order can no longer be cancelled (`order_not_cancellable`), has a waybill to delete first (`shipment_exists`), or the customer is paying right now (`payment_in_progress`).',
        ),
      },
    },
  },
  '/admin/orders/{id}/return': {
    post: {
      operationId: 'returnAdminOrder',
      tags: ['admin'],
      summary: 'Register a return of a delivered order (permission `orders:write`)',
      description:
        'The customer sent a delivered order back within the 14-day return period: the order becomes `refund_pending` and its payment is refunded in full (card: by a queued job; cash on delivery: staff send a bank transfer and record it). Returned goods are not restocked automatically. The reason is shown on the order. Repeating it on a returned order changes nothing.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: returnOrderRequestSchema } } },
      responses: {
        '200': {
          description: 'The order, now `refund_pending`.',
          content: { 'application/json': { schema: adminOrderSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such order (`not_found`).'),
        '409': problem(
          'The return period has ended (`return_period_ended`), or the order is not delivered (`order_not_returnable`).',
        ),
      },
    },
  },
  '/admin/orders/{id}/late-return': {
    post: {
      operationId: 'returnAdminOrderLate',
      tags: ['admin'],
      summary: 'Take back a completed order after its return period (permission `orders:write`)',
      description:
        'The shop agreed to take back an order whose return period is over. Its payment is refunded in full with a return receipt (card: by a queued job; cash on delivery: staff send a bank transfer and record it), and the order stays `completed`. The reason is kept in the audit log. Returned goods are not restocked automatically. When the payment already has a refund, nothing changes.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: returnOrderRequestSchema } } },
      responses: {
        '200': {
          description: 'The order, still `completed`, with its refund.',
          content: { 'application/json': { schema: adminOrderSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such order (`not_found`).'),
        '409': problem('The order is not completed (`order_not_completed`).'),
      },
    },
  },
  '/admin/orders/{id}/refund/bank-transfer': {
    post: {
      operationId: 'refundAdminOrderByTransfer',
      tags: ['admin'],
      summary: 'Replace a refused card refund by a bank transfer (permission `orders:write`)',
      description:
        'The provider refused the card refund. Call this **before** sending the money: the shop stops retrying the card, and a `bank_transfer` refund waits until staff record it (`/admin/orders/{id}/refund/recorded`). If the provider says the money already went back, the card refund is settled instead and nothing is left to send. Repeating it changes nothing.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      responses: {
        '200': {
          description: 'The order, with the refund to send or the settled one.',
          content: { 'application/json': { schema: adminOrderSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such order (`not_found`).'),
        '409': problem('The order has no refused card refund (`refund_not_refused`).'),
        '503': problem(
          'The provider gave no clear answer or still runs a card refund, so the money may already be on its way back (`provider_unavailable`). Do not send it; try again later.',
        ),
      },
    },
  },
  '/admin/orders/{id}/refund/recorded': {
    post: {
      operationId: 'recordAdminOrderRefund',
      tags: ['admin'],
      summary: 'Record a refund sent by bank transfer (permission `orders:write`)',
      description:
        'Staff sent the money back by bank transfer outside the shop (cash on delivery, or a refused card refund): the refund named by `refundId` is recorded with the bank reference, and the order becomes `refunded` (an excess payment leaves it as it is). Repeating it with the same reference changes nothing. It also confirms a card refund LiqPay pays from later payments (`from_future_income`) once 14 days passed without its confirmation. Only refunds with `recordable: true` are accepted.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: recordRefundRequestSchema } } },
      responses: {
        '200': {
          description: 'The order, now `refunded`.',
          content: { 'application/json': { schema: adminOrderSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such order (`not_found`).'),
        '409': problem(
          'The refund is not waiting to be recorded (`refund_not_recordable`), or it was recorded with another reference or by somebody else without one, so the money may have been sent twice (`refund_recorded_differently`).',
        ),
      },
    },
  },
  '/admin/orders/{id}/receipt/recorded': {
    post: {
      operationId: 'recordAdminOrderReceipt',
      tags: ['admin'],
      summary: 'Record a fiscal receipt issued by hand (permission `orders:write`)',
      description:
        "The shop could not issue a sale or return receipt, so staff issued it in Checkbox's cabinet: the failed receipt named by `receiptId` becomes `issued` with its fiscal code, and the shop never sends it again. Nothing is sent to Checkbox or to the customer. Repeating it with the same code changes nothing. Only receipts with `recordable: true` are accepted: failed for good, and for a sale, paid. If the order is refunded later, its return receipt has to be issued by hand as well (`sale_receipt_by_hand`).",
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: recordReceiptRequestSchema } } },
      responses: {
        '200': {
          description: 'The order, with the receipt `issued`.',
          content: { 'application/json': { schema: adminOrderSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such order, or no such receipt on it (`not_found`).'),
        '409': problem(
          'The shop still tries this receipt or has issued it (`receipt_not_recordable`), it was recorded with another code, so the customer may have two (`receipt_recorded_differently`), or the code belongs to another receipt (`fiscal_code_taken`).',
        ),
      },
    },
  },
  '/admin/orders/{id}/shipment': {
    post: {
      operationId: 'createShipment',
      tags: ['admin'],
      summary:
        'Create the Nova Poshta waybill for an order being packed (permission `orders:write`)',
      description:
        'Registers the recipient and creates the waybill at Nova Poshta now; the customer pays Nova Poshta at pickup, and cash-on-delivery orders get payment control for the order total. If Nova Poshta does not answer, the shipment comes back `queued` and a background job creates the waybill. Repeating it while a waybill exists or is queued returns that one.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: createShipmentRequestSchema } } },
      responses: {
        '201': {
          description:
            'The shipment: `created` with its waybill number, or `queued` / `creating` while it waits for Nova Poshta, or `needs_check` when Nova Poshta did not answer the create call in time: it may hold the waybill, so nothing is retried until staff check its cabinet and delete the shipment.',
          content: { 'application/json': { schema: adminShipmentSchema } },
        },
        '400': badRequest(
          'Invalid request (`validation_error`); a parcel too large or heavy for a locker (`parcel_too_large_for_locker`) or worth more than 29,000 UAH (`order_too_valuable_for_locker`); or Nova Poshta refused the waybill (`carrier_refused`, with its `errorCodes` and the failed `shipment`).',
        ),
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such order (`not_found`).'),
        '409': problem(
          'The order is not being packed (`order_not_ready_for_shipment`), or has no pickup point (`order_without_pickup_point`).',
        ),
        '503': problem('Nova Poshta is not set up for this shop (`shipping_not_configured`).'),
      },
    },
    delete: {
      operationId: 'cancelShipment',
      tags: ['admin'],
      summary: 'Delete the order’s waybill (permission `orders:write`)',
      description:
        'A created waybill is deleted at Nova Poshta, which allows it only before it processes the parcel; a queued one is cancelled before it is created. `shipmentId` names the shipment to delete, so a page loaded before a colleague made a new waybill cannot delete that one. The shipment becomes `cancelled`, and the order can get a new one.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema, query: cancelShipmentQuerySchema },
      responses: {
        '200': {
          description: 'The shipment, now `cancelled`.',
          content: { 'application/json': { schema: adminShipmentSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such order, or it has no waybill (`not_found`).'),
        '409': problem(
          'The parcel is already with Nova Poshta, or Nova Poshta no longer lets the waybill be deleted (`waybill_not_deletable`, with its `errorCodes`, empty when it was not asked), or it is being created right now (`shipment_busy`), or Nova Poshta may have made it without the shop knowing, so staff first look for it in the Nova Poshta cabinet and then repeat the request (`waybill_unconfirmed`), or the order has another waybill by now (`shipment_changed`).',
        ),
        '503': problem('Nova Poshta did not answer; nothing changed (`carrier_unavailable`).'),
      },
    },
  },
  '/admin/orders/{id}/shipment/close': {
    post: {
      operationId: 'closeAdminOrderParcel',
      tags: ['admin'],
      summary: 'Close a sent parcel that will not reach the customer (permission `orders:write`)',
      description:
        'For a sent parcel tracking cannot finish: Nova Poshta lost it, or the shop no longer tracks it (60 days unfinished, or its waybill is gone at Nova Poshta). A card order becomes `refund_pending` and its payment is refunded in full by a queued job; a cash-on-delivery order becomes `returned`. Returned goods are not restocked automatically. The reason is shown on the order. Repeating it changes nothing.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: closeParcelRequestSchema } } },
      responses: {
        '200': {
          description: 'The order, now `refund_pending` (card) or `returned` (cash on delivery).',
          content: { 'application/json': { schema: adminOrderSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such order (`not_found`).'),
        '409': problem(
          'The order has no sent parcel, or tracking still follows it (`parcel_not_closable`).',
        ),
      },
    },
  },
  '/admin/shipments/bulk': {
    post: {
      operationId: 'createShipmentsInBulk',
      tags: ['admin'],
      summary: 'Queue waybills for several packed orders (permission `orders:write`)',
      description:
        'Up to 50 orders, each with its own parcel. Each is checked like a single waybill and queued; the background job creates the waybills. One refused order does not stop the others: each result has the shipment or the reason.',
      security: SESSION_SECURITY,
      requestBody: { content: { 'application/json': { schema: bulkShipmentRequestSchema } } },
      responses: {
        '200': {
          description: 'One result per order, in the request’s order.',
          content: { 'application/json': { schema: bulkShipmentResponseSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '503': problem('Nova Poshta is not set up for this shop (`shipping_not_configured`).'),
      },
    },
  },
  '/admin/shipments/print': {
    get: {
      operationId: 'printWaybills',
      tags: ['admin'],
      summary: 'Labels or waybills to print, as one PDF (permission `orders:read`)',
      description:
        'Made by Nova Poshta, for up to 50 orders whose parcels are still with the shop. `format`: `labels_a4` (six labels to a sheet), `labels_100x100` (for a label printer) or `waybills` (the waybill itself on A4). All or nothing: one order that cannot be printed stops the request, so no parcel is left without its label unnoticed.',
      security: SESSION_SECURITY,
      requestParams: { query: printWaybillsQuerySchema },
      responses: {
        '200': {
          description: 'The PDF.',
          content: { 'application/pdf': { schema: waybillsPdfSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '409': problem(
          'Some orders have no waybill, or their parcel is already with Nova Poshta (`waybill_not_printable`, with their `orderIds`).',
        ),
        '503': problem(
          'Nova Poshta sent no PDF (`carrier_unavailable`), or is not set up for this shop (`shipping_not_configured`).',
        ),
      },
    },
  },
  '/admin/reviews': {
    get: {
      operationId: 'listReviews',
      tags: ['admin'],
      summary: 'Reviews to check, or checked (permission `feedback:moderate`)',
      description: 'Those that wait come in the order they were sent, the others newest first.',
      security: SESSION_SECURITY,
      requestParams: { query: adminReviewListQuerySchema },
      responses: {
        '200': {
          description: 'A page of reviews.',
          content: { 'application/json': { schema: adminReviewListSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
      },
    },
  },
  '/admin/review-photos/{id}': {
    get: {
      operationId: 'getReviewPhoto',
      tags: ['admin'],
      summary: 'A photo of a review (permission `feedback:moderate`)',
      description:
        'As the worker drew it, never the file that was sent. `Cache-Control: private, no-store`.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema, query: reviewPhotoQuerySchema },
      responses: {
        '200': {
          description: 'The picture.',
          content: { 'image/webp': { schema: photoFileSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such photo, or it is not drawn yet (`not_found`).'),
        '503': problem('Photo storage is not responding (`storage_unavailable`).'),
      },
    },
  },
  '/admin/reviews/{id}/approve': {
    post: {
      operationId: 'approveReview',
      tags: ['admin'],
      summary: 'Show a review to customers (permission `feedback:moderate`)',
      description:
        'With the photos in `photoIds`; its others are deleted. An earlier review of the product by the same person is deleted.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: approveReviewSchema } } },
      responses: {
        '200': {
          description: 'The review, approved.',
          content: { 'application/json': { schema: adminReviewSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such review (`not_found`).'),
        '409': problem(
          'Somebody changed it since (`stale_version`), or its photos are still being prepared (`photos_not_ready`).',
        ),
        '503': problem('Photo storage is not responding (`storage_unavailable`).'),
      },
    },
  },
  '/admin/reviews/{id}/refuse': {
    post: {
      operationId: 'refuseReview',
      tags: ['admin'],
      summary: 'Keep a review from customers (permission `feedback:moderate`)',
      description:
        'Also takes back one they see. The reason is for staff only; nobody writes to the customer. Deleted after 90 days.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: refuseReviewSchema } } },
      responses: {
        '200': {
          description: 'The review, refused.',
          content: { 'application/json': { schema: adminReviewSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such review (`not_found`).'),
        '409': problem('Somebody changed it since (`stale_version`).'),
      },
    },
  },
  '/admin/reviews/{id}/reply': {
    put: {
      operationId: 'replyToReview',
      tags: ['admin'],
      summary: 'Answer a review under it (permission `feedback:moderate`)',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: replyToReviewSchema } } },
      responses: {
        '200': {
          description: 'The review with the answer, or without one.',
          content: { 'application/json': { schema: adminReviewSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such review (`not_found`).'),
        '409': problem(
          'Somebody changed it since (`stale_version`), or customers do not see it (`not_approved`).',
        ),
      },
    },
  },
  '/admin/users': {
    get: {
      operationId: 'listUsers',
      tags: ['admin'],
      summary: 'Users, newest first (permission `users:read`)',
      security: SESSION_SECURITY,
      requestParams: { query: adminUserListQuerySchema },
      responses: {
        '200': {
          description: 'A page of users.',
          content: { 'application/json': { schema: adminUserListSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
      },
    },
  },
  '/admin/users/{id}': {
    get: {
      operationId: 'getUser',
      tags: ['admin'],
      summary: 'One user (permission `users:read`)',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      responses: {
        '200': {
          description: 'The user.',
          content: { 'application/json': { schema: adminUserSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such user (`not_found`).'),
      },
    },
  },
  '/admin/users/{id}/role': {
    put: {
      operationId: 'changeUserRole',
      tags: ['admin'],
      summary: "Change a user's role and end their sessions (permission `users:manage`)",
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: changeRoleRequestSchema } } },
      responses: {
        '200': {
          description: 'The user with the new role.',
          content: { 'application/json': { schema: adminUserSchema } },
        },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': problem(
          'Missing the permission (`forbidden`), the second factor is not set up or not passed (`second_factor_setup_required`, `second_factor_required`), or the user is changing their own role (`own_role`).',
        ),
        '404': problem('No such user (`not_found`).'),
        '409': problem(
          'It would leave the shop without an admin (`last_admin`), or a staff role needs a verified email (`email_not_verified`).',
        ),
      },
    },
  },
  '/admin/users/{id}/sessions': {
    delete: {
      operationId: 'revokeUserSessions',
      tags: ['admin'],
      summary: 'Sign a user out of every device (permission `users:manage`)',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      responses: {
        '204': { description: "The user's sessions are ended." },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such user (`not_found`).'),
      },
    },
  },
  '/admin/users/{id}/deletion': {
    post: {
      operationId: 'deleteUser',
      tags: ['admin'],
      summary: "Delete a customer's account for good (permission `users:manage`)",
      description:
        'Removes the name, email, phone, password, sessions and cart. Orders, with their contacts, receipts and payments stay, as tax law requires. The email can register again.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      requestBody: { content: { 'application/json': { schema: deleteUserRequestSchema } } },
      responses: {
        '204': { description: 'The account is deleted.' },
        '400': badRequest(
          "The request is invalid (`validation_error`), with `email_mismatch` at `/email` when it is not the account's.",
        ),
        '401': unauthenticated,
        '403': forbidden,
        '404': problem('No such user, or already deleted (`not_found`).'),
        '409': problem(
          'A staff account (`not_a_customer`), or an order that has not ended or money the customer has yet to get back (`orders_in_progress`).',
        ),
      },
    },
  },
  '/admin/users/{id}/second-factor': {
    delete: {
      operationId: 'resetUserSecondFactor',
      tags: ['admin'],
      summary: "Remove a user's second factor, e.g. after a lost phone (permission `users:manage`)",
      description:
        'Also ends their sessions and their password. They get an email with a link to set a new one, then sign in and set it up again. Nothing changes for a user without one.',
      security: SESSION_SECURITY,
      requestParams: { path: idParamsSchema },
      responses: {
        '204': { description: 'The user has no second factor.' },
        '400': invalidRequest,
        '401': unauthenticated,
        '403': problem(
          'Missing the permission (`forbidden`), the second factor is not set up or not passed (`second_factor_setup_required`, `second_factor_required`), or it is the admin’s own (`own_second_factor`).',
        ),
        '404': problem('No such user (`not_found`).'),
      },
    },
  },
  '/health/live': {
    get: {
      operationId: 'getLiveness',
      tags: ['health'],
      summary: 'Liveness probe',
      responses: {
        '200': {
          description: 'The process is up.',
          content: { 'application/json': { schema: livenessSchema } },
        },
      },
    },
  },
  '/health/ready': {
    get: {
      operationId: 'getReadiness',
      tags: ['health'],
      summary: 'Readiness probe for the load balancer',
      responses: {
        '200': {
          description: 'The instance can serve traffic (possibly degraded).',
          content: { 'application/json': { schema: readinessSchema } },
        },
        '503': {
          description: 'Postgres is unavailable.',
          content: { 'application/problem+json': { schema: readinessProblemSchema } },
        },
      },
    },
  },
  '/health/status': {
    get: {
      operationId: 'getSystemStatus',
      tags: ['health'],
      summary: 'Status page for an outside uptime service',
      description:
        'Unlike readiness, it also covers the worker and what waits for it. The result may be five seconds old.',
      responses: {
        '200': {
          description: 'Everything works.',
          content: { 'application/json': { schema: systemStatusSchema } },
        },
        '503': {
          description: 'Somebody has to look.',
          content: { 'application/problem+json': { schema: systemStatusProblemSchema } },
        },
      },
    },
  },
};

/**
 * The documented operations, with their Zod schemas: the API's contract test checks that each
 * route validates, answers and parses its response with these very schemas (#128, F1).
 */
export const API_PATHS = paths;

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

/**
 * What every operation shares, added in one place so no route can miss it (#128):
 * - 429 `rate_limited` and 503 `database_busy`, which any route but the health probes can
 *   answer. A route's own 429 is kept, and its own 503 (`storage_unavailable`) extended;
 * - a request body, when there is one, is required: generated clients must not let a call
 *   without it compile.
 */
function withSharedResponses(all: NonNullable<ZodOpenApiObject['paths']>) {
  return Object.fromEntries(
    Object.entries(all).map(([path, item]) => {
      if (path.startsWith('/health/')) return [path, item];
      const shared = { ...item };
      for (const method of METHODS) {
        const operation = item[method];
        if (operation !== undefined) shared[method] = withShared(operation);
      }
      return [path, shared];
    }),
  );
}

function withShared(operation: ZodOpenApiOperationObject): ZodOpenApiOperationObject {
  const responses = { ...operation.responses };
  const own = responses['503'] as ZodOpenApiResponseObject | undefined;
  responses['429'] ??= rateLimited;
  // Fastify's own refusals of a body, before any route code runs (#185 J15).
  if (operation.requestBody !== undefined) {
    responses['413'] = problem('The body is larger than the API accepts (`payload_too_large`).');
    responses['415'] = problem(
      'The body is not in a content type this route accepts (`unsupported_media_type`).',
    );
  }
  responses['503'] = {
    description: [own?.description, DATABASE_BUSY].filter(Boolean).join(' '),
    headers: retryAfter,
    content: { 'application/problem+json': { schema: problemDetailsSchema } },
  };
  return {
    ...operation,
    ...(operation.requestBody === undefined
      ? {}
      : { requestBody: { ...operation.requestBody, required: true } }),
    responses,
  };
}

export function createOpenApiDocument(): ReturnType<typeof createDocument> {
  return createDocument({
    openapi: '3.1.0',
    info: { title: 'Shop API', version: '0.0.0' },
    paths: withSharedResponses(paths),
    components: {
      securitySchemes: {
        session: {
          type: 'http',
          scheme: 'bearer',
          description: 'Session token from `POST /auth/login` or `POST /auth/register` (ADR 0012).',
        },
      },
    },
  });
}

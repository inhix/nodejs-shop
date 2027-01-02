/**
 * Every table in the database. Each module defines its tables in
 * `src/<module>/<module>.schema.ts` and they are re-exported here, for two readers:
 * the Drizzle client (query types) and drizzle-kit (migrations). A table missing here
 * never gets a migration.
 *
 * This is the only file outside a module allowed to import its schema (see eslint.config.js).
 */
export { cartItems, carts } from '../cart/cart.schema.js';
export {
  backInStockRequests,
  categories,
  categoryOldSlugs,
  hiddenSearches,
  detailsTemplates,
  productDetails,
  photoSizes,
  productImages,
  productOldSlugs,
  productPopularity,
  productRatings,
  productVariants,
  products,
  searchCounts,
} from '../catalog/catalog.schema.js';
export { productReviews, reviewPhotos } from '../feedback/feedback.schema.js';
export { inventoryReservations, stockLevels } from '../inventory/inventory.schema.js';
export {
  orderItems,
  orders,
  orderStaffNotes,
  orderStatusHistory,
} from '../orders/orders.schema.js';
export { paymentEvents, payments, payoutChecks, refunds } from '../payments/payments.schema.js';
export { auditLog } from '../platform/audit/audit.schema.js';
export { outboxEvents } from '../platform/outbox/outbox.schema.js';
export { deliveryCities, pickupPoints, shipments } from '../shipping/shipping.schema.js';
export { fiscalReceipts } from '../fiscalization/fiscalization.schema.js';
export { emailMessages } from '../notifications/notifications.schema.js';
export { codBlocks, discountCodes, discountRedemptions } from '../checkout/checkout.schema.js';
export { pageVersions, shopSettings } from '../settings/settings.schema.js';
export { supportMessages } from '../support/support.schema.js';
export {
  secondFactorRecoveryCodes,
  secondFactors,
  sessions,
  users,
} from '../users/users.schema.js';

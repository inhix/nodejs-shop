/**
 * Photos customers send (ADR 0060). The browser makes them this small first, so the picture is enough
 * to see a seam and quick to send from a phone; the API and the worker refuse anything larger.
 */
export const MAX_CUSTOMER_PHOTO_SIDE = 2_000;
export const MAX_CUSTOMER_PHOTO_BYTES = 2 * 1024 * 1024;

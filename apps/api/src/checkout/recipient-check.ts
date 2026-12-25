import { HttpStatus } from '@nestjs/common';
import type { FieldError, PaymentMethod } from '@shop/contracts';

import { ProblemException } from '../http/problem-details.filter.js';
import { ukrainianPhone } from '../platform/phone.js';
import { LOCKER_LIMITS } from '../shipping/locker-limits.js';
import type { OrderPickupPoint } from '../shipping/shipping.service.js';
import { recipientName } from './recipient-name.js';

/**
 * What Nova Poshta needs of a recipient and a pickup point (ADR 0020), checked the same at checkout
 * and when staff correct an order. Each problem is added to `errors` under its pointer.
 */

/** The phone as E.164, or `invalid_phone` (#232). */
export function checkedPhone(input: string, pointer: string, errors: FieldError[]): string {
  const phone = ukrainianPhone(input);
  if (phone !== undefined) return phone;
  errors.push({
    in: 'body',
    pointer,
    code: 'invalid_phone',
    detail: 'A Ukrainian mobile number, e.g. 050 123 45 67.',
  });
  return '';
}

/** A name part as stored, or `cyrillic_required` (#245). */
export function checkedName(input: string, pointer: string, errors: FieldError[]): string {
  const name = recipientName(input);
  if (name !== undefined) return name;
  errors.push({
    in: 'body',
    pointer,
    code: 'cyrillic_required',
    detail: 'In Ukrainian letters, as on the recipient’s ID: Nova Poshta checks it at pickup.',
  });
  return '';
}

/** ADR 0020: Nova Poshta disables payment control at its lockers. */
export const lockersByCardOnly = {
  code: 'cod_not_available_at_locker',
  detail: 'Cash on delivery goes to a branch only. Choose a branch, or pay by card.',
} as const;

/** Refuses a point customers cannot pick now, or a locker for a cash-on-delivery order. */
export function assertPointFits(
  point: OrderPickupPoint | undefined,
  paymentMethod: PaymentMethod,
): asserts point is OrderPickupPoint {
  if (point === undefined) {
    throw new ProblemException(HttpStatus.CONFLICT, {
      code: 'pickup_point_unavailable',
      detail: 'This pickup point is closed or no longer exists. Choose another one.',
    });
  }
  if (paymentMethod === 'cod' && point.kind === 'locker') {
    throw new ProblemException(HttpStatus.BAD_REQUEST, lockersByCardOnly);
  }
}

/** #249: Nova Poshta takes a locker parcel worth up to 29,000 UAH. */
export function assertValueFits(point: OrderPickupPoint, total: number): void {
  if (point.kind !== 'locker' || total <= LOCKER_LIMITS.declaredValue) return;
  throw new ProblemException(HttpStatus.BAD_REQUEST, {
    code: 'order_too_valuable_for_locker',
    detail: 'A parcel locker takes orders up to 29,000 UAH. Choose a branch.',
  });
}

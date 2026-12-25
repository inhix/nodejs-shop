import type { OrderStatus, ShipmentStatus } from '@shop/contracts';

/**
 * Whether staff may delete an order's shipment (#251, #413). Only while the parcel is still with
 * the shop: once Nova Poshta has it, deleting the shipment would stop its tracking and drop a COD
 * order's receipt draft. That goes for a lost parcel too: its order is `shipped`, and staff close it.
 * Only one lost before #470 S8, whose order is still `fulfilling`, may be cleared.
 *
 * `busy`: a waybill is being created right now; ask again in a minute. Once that attempt's claim
 * ran out (`claimExpired`) nobody is creating it any more, so it can be cleared (#427 O1).
 */
export function waybillDeletion(
  shipment: ShipmentStatus,
  order: OrderStatus,
  claimExpired: boolean,
): 'allowed' | 'busy' | 'refused' {
  switch (shipment) {
    case 'queued':
    case 'needs_check':
    case 'created':
      return 'allowed';
    case 'creating':
      return claimExpired ? 'allowed' : 'busy';
    case 'lost':
      return order === 'fulfilling' ? 'allowed' : 'refused';
    case 'in_transit':
    case 'arrived':
    case 'delivered':
    case 'returning':
    case 'returned':
    case 'failed':
    case 'cancelled':
      return 'refused';
  }
}

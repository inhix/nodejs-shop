import { describe, expect, it } from 'vitest';

import { outboundStatus, returnStatus } from './tracking.js';

describe('Nova Poshta tracking codes (#253)', () => {
  it.each([
    ['1', 'created'],
    ['2', 'cancelled'],
    ['4', 'in_transit'],
    ['41', 'in_transit'],
    ['5', 'in_transit'],
    ['6', 'in_transit'],
    ['12', 'in_transit'],
    ['15', 'in_transit'],
    ['101', 'in_transit'],
    ['104', 'in_transit'],
    ['107', 'in_transit'],
    ['111', 'in_transit'],
    ['112', 'in_transit'],
    ['7', 'arrived'],
    ['8', 'arrived'],
    ['9', 'delivered'],
    ['10', 'delivered'],
    ['11', 'delivered'],
    ['106', 'delivered'],
    ['102', 'returning'],
    ['103', 'returning'],
    ['105', 'returning'],
    ['124', 'lost'],
  ])('maps code %s to %s', (code, status) => {
    expect(outboundStatus(code)).toBe(status);
  });

  it('keeps codes the table does not list as unknown', () => {
    expect(outboundStatus('3')).toBe('unknown');
    expect(outboundStatus('999')).toBe('unknown');
  });

  it('counts the return waybill as back with the shop once received', () => {
    expect(returnStatus('9')).toBe('returned');
    expect(returnStatus('10')).toBe('returned');
    expect(returnStatus('11')).toBe('returned');
    expect(returnStatus('5')).toBe('returning');
    expect(returnStatus('7')).toBe('returning');
    expect(returnStatus('124')).toBe('lost');
  });
});

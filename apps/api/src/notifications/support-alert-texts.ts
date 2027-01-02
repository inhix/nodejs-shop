import type { SupportRequestKind } from '@shop/contracts';

import type { WaitingRequest } from '../support/support-alerts.service.js';

const WHAT: Readonly<Record<SupportRequestKind, string>> = { message: 'повідомлення з сайту' };

/** Never more about the customer than this: the texts go to another company (ADR 0057). */
function orderLine({ orderNumber }: WaitingRequest): string {
  return orderNumber === null ? '' : `\nЗамовлення №${String(orderNumber)} (номер вписав покупець)`;
}

export function newRequestText(request: WaitingRequest): string {
  return `Нове ${WHAT[request.kind]}.${orderLine(request)}`;
}

export function reminderText(requests: readonly WaitingRequest[]): string {
  const [first] = requests;
  return first !== undefined && requests.length === 1
    ? `Ніхто ще не взяв ${WHAT[first.kind]}.${orderLine(first)}`
    : `Звернень, які ще ніхто не взяв: ${String(requests.length)}.`;
}

/** The request's page of the admin, or the list for several. */
export function requestsUrl(adminUrl: string, requests: readonly WaitingRequest[]): string {
  const [first] = requests;
  return first !== undefined && requests.length === 1
    ? `${adminUrl}/requests/${first.id}`
    : `${adminUrl}/requests`;
}

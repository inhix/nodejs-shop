import { escapeHtml, htmlLayout } from './format.js';
import type { RenderedEmail } from './format.js';

export interface StaffAlert {
  /** What happened, e.g. "Зайва оплата". */
  readonly title: string;
  readonly orderNumber: number | null;
  /** Facts as label and value: amounts, reasons, record IDs. Never customer contact details. */
  readonly facts: readonly (readonly [string, string])[];
  /** What staff should do. */
  readonly action: string;
}

/** An alert to the shop's staff (#265), in Ukrainian. The subject starts with the shop's name. */
export function renderStaffAlert(alert: StaffAlert, shopName: string): RenderedEmail {
  const subject = `[${shopName}] ${alert.title}${alert.orderNumber === null ? '' : `: замовлення №${String(alert.orderNumber)}`}`;
  const text = [
    alert.title,
    '',
    ...(alert.orderNumber === null ? [] : [`Замовлення: №${String(alert.orderNumber)}`]),
    ...alert.facts.map(([label, value]) => `${label}: ${value}`),
    '',
    alert.action,
  ].join('\n');
  const rows = [
    ...(alert.orderNumber === null
      ? []
      : ([['Замовлення', `№${String(alert.orderNumber)}`]] as const)),
    ...alert.facts,
  ]
    .map(
      ([label, value]) =>
        `<tr><td style="padding: 4px 12px 4px 0; color: #555;">${escapeHtml(label)}</td><td style="padding: 4px 0;">${escapeHtml(value)}</td></tr>`,
    )
    .join('\n');
  const html = htmlLayout(
    'uk',
    subject,
    `<h2 style="font-size: 18px;">${escapeHtml(alert.title)}</h2>
<table style="border-collapse: collapse;">
${rows}
</table>
<p>${escapeHtml(alert.action)}</p>`,
  );
  return { subject, text, html };
}

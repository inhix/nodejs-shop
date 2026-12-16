/**
 * `pnpm --filter @shop/api shipping:sender-refs [branch number]` (#249): prints the shop's Nova
 * Poshta sender references for `.env`, read from the account the API key belongs to. Read-only.
 * The branch number is the one parcels are handed in at, in the sender's city. Never imported by
 * the app.
 */
import { z } from 'zod';

import { OFFICIAL_PROVIDER_URLS } from '../config/config.js';
import { NovaPoshtaProvider } from './nova-poshta/nova-poshta.provider.js';

const env = z
  .object({
    NOVA_POSHTA_API_KEY: z.string().min(1),
    NOVA_POSHTA_API_URL: z.url().default(OFFICIAL_PROVIDER_URLS.NOVA_POSHTA_API_URL),
  })
  .safeParse(process.env);
if (!env.success) {
  process.stderr.write('Set NOVA_POSHTA_API_KEY in the root .env first.\n');
  process.exit(1);
}

const client = new NovaPoshtaProvider({
  baseUrl: env.data.NOVA_POSHTA_API_URL.replace(/\/+$/, ''),
  apiKey: env.data.NOVA_POSHTA_API_KEY,
});
const branchNumber = process.argv[2];

const senderSchema = z.object({ Ref: z.string(), City: z.string(), CityDescription: z.string() });
const contactSchema = z.object({ Ref: z.string(), Phones: z.string() });
const pointSchema = z.object({ Ref: z.string(), Number: z.union([z.string(), z.number()]) });

const senders = await client.call('Counterparty', 'getCounterparties', {
  CounterpartyProperty: 'Sender',
  Page: '1',
});
const sender = senderSchema.safeParse(senders.data[0]);
if (!sender.success) {
  process.stderr.write('The account has no sender counterparty.\n');
  process.exit(1);
}
const contacts = await client.call('Counterparty', 'getCounterpartyContactPersons', {
  Ref: sender.data.Ref,
  Page: '1',
});
const contact = contactSchema.safeParse(contacts.data[0]);
if (!contact.success) {
  process.stderr.write('The sender has no contact person.\n');
  process.exit(1);
}

let addressRef: string | undefined;
if (branchNumber !== undefined) {
  for (let page = 1; page <= 50 && addressRef === undefined; page += 1) {
    const points = await client.call('Address', 'getWarehouses', {
      CityRef: sender.data.City,
      Page: String(page),
      Limit: '500',
    });
    if (points.data.length === 0) break;
    for (const row of points.data) {
      const point = pointSchema.safeParse(row);
      if (point.success && String(point.data.Number) === branchNumber) addressRef = point.data.Ref;
    }
    // Stay under Nova Poshta's rate limit between pages.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

const phone = contact.data.Phones.replace(/\D/g, '').replace(/^0/, '380');
process.stdout.write(
  [
    `# Sender in ${sender.data.CityDescription}. Add to the root .env:`,
    `NOVA_POSHTA_SENDER_REF=${sender.data.Ref}`,
    `NOVA_POSHTA_SENDER_CONTACT_REF=${contact.data.Ref}`,
    `NOVA_POSHTA_SENDER_CITY_REF=${sender.data.City}`,
    addressRef === undefined
      ? `# NOVA_POSHTA_SENDER_ADDRESS_REF=  (run again with your branch number${branchNumber === undefined ? '' : `; №${branchNumber} not found in ${sender.data.CityDescription}`})`
      : `NOVA_POSHTA_SENDER_ADDRESS_REF=${addressRef}`,
    `NOVA_POSHTA_SENDER_PHONE=+${phone}`,
    '',
  ].join('\n'),
);

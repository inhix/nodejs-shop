# Try waybills locally

Nova Poshta has no test environment: a waybill created with a real key is a real one. For
development there is a stand-in (#435) that behaves as `docs/vendor/nova-poshta/api.md` describes.
Nothing leaves this machine.

1. Start it; it listens on `http://127.0.0.1:3010` (`FAKE_NOVA_POSHTA_PORT` changes it):

   ```sh
   pnpm --filter @shop/api fake:nova-poshta
   ```

2. Start the shop with these variables. Given before the command they win over `.env`, so a real
   key there stays untouched and unused:

   ```sh
   NOVA_POSHTA_API_URL=http://127.0.0.1:3010 \
   NOVA_POSHTA_API_KEY=fake \
   NOVA_POSHTA_SENDER_REF=fake-sender \
   NOVA_POSHTA_SENDER_CONTACT_REF=fake-contact \
   NOVA_POSHTA_SENDER_CITY_REF=fake-city \
   NOVA_POSHTA_SENDER_ADDRESS_REF=fake-branch \
   NOVA_POSHTA_SENDER_PHONE=+380501234567 \
   pnpm dev
   ```

3. Create a waybill for an order being packed, then open http://127.0.0.1:3010:
   - **move the parcel**: handed over, arrived, collected, refused (it then travels back on a
     waybill of its own), lost, or its waybill gone ("Накладна зникла"). The last two work on the
     return waybill too. The fake asks the worker to track parcels at once, through
     `REDIS_URL`; without it the shop learns at the next run, every 2 hours;
   - **the next waybill**: create it; refuse it; create it but drop the answer (`needs_check`);
     or be unavailable (`queued`, then the worker creates it).

Printing (#440) works too: the labels are test PDFs that say so. With any `NOVA_POSHTA_API_URL` but
the official one, files to print come from that same address, never from the real Nova Poshta.

It also refuses what Nova Poshta does: a recipient's name in Latin letters, payment control at a
locker, and deleting a waybill once the parcel was handed over.

The fake has no cities or branches. Fill the directory first, with a real key or
`demo-pickup-points.sql`; a sync against the fake fails and changes nothing.

State is in memory: after a restart the fake knows none of its waybills. Orders whose parcel was not
handed over stay as they are; one already on its way counts as no longer tracked after two runs.

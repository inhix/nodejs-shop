# Money problems: what a staff alert means and what to do

Every alert below arrives by email at `STAFF_ALERT_EMAIL`, in Ukrainian, with the order number
and record IDs, never the customer's contact details (look the order up in the admin by its
number). Each one is also an error line in the logs. The shop never moves money on its own
beyond what is described here; anything else is a person's decision.

## "Зайва оплата" (excess payment)

**What happened.** A provider took money the order could not use (ADR 0019):

- *Paid twice* (`duplicate`): the customer completed two payment pages for one order, e.g. in two
  tabs, or monobank and then LiqPay.
- *Paid after the order closed* (`order_not_payable`): the payment landed after the order was
  cancelled, had expired, or was switched to cash on delivery. One returned in the cabinet before
  the shop heard of it is reported this way too.
- *Another sum than the order's*: the alert names the order's sum. Both receipts are made by hand.

**What the shop already does.** The extra payment is refunded in full automatically
(`payments.refund_excess`, ADR 0022). The order itself is not changed: if it was paid once, it
goes ahead as normal. The customer gets an email with the amount, the reason and that the money goes
back (`notifications.payment_excess`, #433), so they need not be told.

**What to do.**

1. Open the order in the admin and check its refunds: the `excess` refund should reach
   `succeeded` within minutes (LiqPay can take longer if it pays the refund from incoming money).
2. If it is `failed`, see "Повернення коштів не вдалося" below.
3. If the order was cancelled and the customer still wants the goods, ask them to order again:
   the refunded payment cannot be moved to a new order.
4. Receipts are automatic: the excess payment gets a sale receipt, and the refund a return
   receipt (#301). If either fails, see "Фіскальний чек не видано" below. A payment of another sum
   than the order's always fails there: its receipts have to be made by hand, for the sum taken.

## "Кошти повернено поза магазином" (refunded outside the shop)

**What happened.** Someone refunded a payment in the monobank or LiqPay cabinet. The shop
recorded it as a `manual` refund and issues the return receipt, but did not change the order
(ADR 0022). The provider usually tells the shop at once. If that message is lost, the shop finds the
refund itself within hours, or about a day when there are many orders, by asking about the card
payments of the last 30 days (#472).

**What to do.** Find out who refunded it and why. If the order should not go ahead, cancel it in
the admin: it becomes "refunded" shortly after, the customer gets the "money returned" email, and no
money is sent again. If it was a mistake and the goods were already sent, contact the customer: the shop
cannot take the money again.

**Better: cancel the order in the admin instead of refunding in the cabinet.** If you must use the
cabinet, cancel the order right after, and return the **full** amount only. The shop does not record
a partial refund and issues no return receipt for it: see the next section.

## "Повернено лише частину оплати" (only a part refunded)

**What happened.** Somebody refunded a part of a payment, or another sum than was paid, in the
provider's cabinet. The shop works with full refunds only, so it recorded nothing: the payment still
counts as paid, and no return receipt is issued. Each further part sends another email.

**What to do.** Check the sum in the cabinet and find out why it was returned.

- **The order should not go ahead:** return the rest in the cabinet as well. The shop then records the
  full refund (alert "Кошти повернено поза магазином"); cancel the order after that. Do not cancel it
  first: the shop would ask the provider for a full refund of a payment that is partly gone.
- **Only a part was meant to go back** (e.g. a faulty piece): the shop cannot do this. Tell the
  accountant, who decides on the return receipt for that part.

## A customer returns an order after 14 days

Not an alert: a decision of the shop, e.g. for a hidden fault. Only when the goods are with you, open the
completed order, press "Повернути після 14 днів" and give the reason.

- **Card:** the shop returns the whole sum itself and issues the return receipt.
- **Cash on delivery:** send the money from the bank as in "A refund by bank transfer" below, then press
  "Записати переказ". The return receipt is issued then.

The order stays "завершено", so the sales figures still count it. Write to the customer yourself: the
shop sends no email about it. Put the goods back in stock by hand after checking them.

## A refund by bank transfer

For cash on delivery, and for a card refund the bank refused. The order page shows the first two points
when you open "Записати переказ".

1. **What the transfer says** (призначення платежу): for returned goods "Повернення коштів за повернутий
   товар згідно із заявою покупця від [дата], замовлення №…"; otherwise "Повернення коштів за замовлення
   №…". Ask the customer for the signed request first.
2. **Above 100 UAH, for returned goods: a return act** (акт повернення коштів) with the buyer's full name
   and passport details, the goods and the fiscal number of the return receipt. Keep it with the
   accounting papers. Do not type passport details into the shop.
3. **Send the money, then press "Записати переказ".** The shop issues the return receipt (cashless, "З
   поточного рахунку"), and its number appears under "Гроші".

**The customer refused the parcel at the post office:** they paid nothing, so there is nothing to refund
and no receipt.

**Who issues the receipt for cash on delivery:** the shop does, through Checkbox (ADR 0021). If a customer
shows a receipt with Nova Poshta's or NovaPay's name for the goods themselves, ask the accountant who has
to issue the return.

## "Повернення коштів не вдалося" (refund refused)

**What happened.** The provider refused a refund for good (not an outage: those are retried). The
money is still with the shop. The alert shows the provider's answer.

**What to do.**

1. Look the payment up in the provider's cabinet by the payment ID in the alert.
2. Common causes: the payment is already refunded there (then the next webhook or reconciliation
   records it), the merchant balance cannot cover the refund, or the card was closed. If the
   provider refused even to say how the payment stands, for a day, the shop gives up as well: check
   that its token or keys still work (#567).
3. The shop tries again once a day (`payments.refund_missing`), excess payments included. If the cause will not go away,
   refund by bank transfer, **in this order**:
   1. Press "Повернути переказом" on the order. The shop asks the provider once more whether the
      money went back, and stops retrying the card. Never send a transfer before this: the next
      retry could succeed, and the customer would be paid twice (#472).
   2. Send the money from the bank.
   3. Press "Записати переказ" and enter the transfer's number. The order becomes "refunded" and
      the return receipt is issued. An excess payment's order stays as it is.

If the page says the bank gave no clear answer, wait: the money may already be on its way. If it
still says so the next day, look at the payment in the provider's cabinet. A partial refund made
there by hand has the same effect: finish that refund in the cabinet instead of sending a transfer.

## "LiqPay поверне кошти з наступних оплат" (LiqPay pays the refund later)

**What happened.** LiqPay took the refund, but pays it out of the shop's next payments (#472). The
order stays "Повертаємо кошти", and the customer gets no "money returned" email yet. The same goes
for a refund somebody made in LiqPay's cabinet (#567).

**What to do.** Nothing, and never send a transfer: the customer would be paid twice. After 14 days
without LiqPay's confirmation a second alert comes ("LiqPay понад 14 днів не підтверджує
повернення"). Then check the payment in LiqPay's cabinet. If the customer has the money, press
"Підтвердити повернення" on the order; if not, ask LiqPay's support.

## "Не надсилайте переказ" and "Кошти повернено двічі" (money back on the card)

**What happened.** Staff chose to return the money by bank transfer, and then the card refund went
through after all (the bank finished it late, or somebody refunded it in the cabinet).

**What to do.**

- **"Не надсилайте переказ":** the shop has called the transfer off and closed the refund. If
  nobody sent the money from the bank yet, there is nothing to do. It can no longer be recorded.
- **"Кошти повернено двічі", or you had already sent it:** check the payment in the provider's
  cabinet. If the customer has the money twice, contact them and agree on returning one of the
  two. When the customer sends it back to the shop's account, it is the shop's own money: **no fiscal
  receipt, and not part of the taxable income**. Keep the bank statement and the correspondence.

## "Фіскальний чек не видано" (fiscal receipt failed)

**What happened.** Checkbox reported the receipt as `ERROR`, refused the receipt itself (e.g. its
goods were already returned), or the shop refused to send it because its total did not match the payment
(`total_mismatch`), its sale receipt had failed (`sale_receipt_failed`), or its sale receipt was issued
by hand (`sale_receipt_by_hand`). For a COD order (#303),
Checkbox could not issue the receipt from its waybill draft (`cod_receipt_error`), or marked the
parcel refused (`cod_cancelled`) although tracking saw it collected. The payment itself is fine;
the receipt is missing.

**Cash on delivery, parcel not collected yet:** the alert says so. Do not issue the receipt by hand
yet: nothing is paid, and a new waybill would give the customer a second one. See the end of the next
paragraph. The receipt appears in "Потребують уваги" only once the parcel is collected; if the parcel
comes back or the waybill is cancelled, it disappears.

**What to do.** Open the Checkbox **web cabinet**, check the register and the shift, and issue the
receipt there by hand. Never use the Checkbox.Kasa or Checkbox Manager apps: Checkbox forbids them
while the shop's own shift is open. If the web cabinet does not let you either, wait until the shift is
closed (every night at 23:45) or ask Checkbox's support. Every card and COD payment needs a receipt,
excess payments included. For a COD order, Checkbox's "Експрес-накладні" list shows the draft and its error. If the parcel was not collected
yet, fix the cause, cancel the waybill and create a new one: the shop registers a new draft (#423).
A `total_mismatch` is expected for an excess payment of another sum
than the order's (issue the receipt for the sum taken); otherwise it is a bug: report it to a developer
with the order number.

**Then record it:** open the order, press "Чек видано вручну" and type the receipt's fiscal code. The
receipt becomes "видано вручну", leaves the "Потребують уваги" list, and the shop never sends it again.
Send the receipt to the customer from the cabinet: the shop does not.

- **Check the number before you confirm:** it cannot be changed afterwards. If it is wrong, tell a developer.
- **No such button?** The shop still tries this receipt (do not issue it by hand), or the
  cash-on-delivery parcel is not marked as collected yet (tracking looks every 2 hours).
- **The order is refunded later:** the shop cannot issue the return receipt for a sale receipt made by
  hand. The same alert comes with `sale_receipt_by_hand`. Issue the return in the cabinet from that
  sale receipt, and record it with the same button. If both are missing, issue the sale first.
- **"Для цього чека вже записали інший номер":** a colleague has issued one too, so the customer may
  have two. Compare them in the cabinet and ask the accountant how to cancel the extra one.

## "Досі не видано фіскальні чеки" (receipts still missing)

**What happened.** One email every morning at 8:35 while card or return receipts are over 6 hours
late, for all of them at once: Checkbox was down, or its register, shift, cashier PIN or license is
not in order. The shop tries each receipt every hour for 3 days (#472). Each line has the order, the
receipt and Checkbox's reason (`no_answer`: it did not answer; `not_issued`: it gave no code, or is
still making the receipt).

**What to do.**

1. Open the Checkbox cabinet and put the register, the shift or the cashier in order. If the PIN or
   the license key has changed, ask a developer to update the shop's settings.
2. **"магазин ще пробує": do not issue it by hand.** The shop issues it within the hour once
   Checkbox works, and the customer would then have two receipts. If the same order is there after
   3 days, find its receipt in the cabinet: Checkbox may be stuck making it (ask its support).
3. **"видайте вручну":** the shop has stopped trying, and Checkbox does not have this receipt. Issue
   it as in the section above and record it on the order. The email names it only once.

## "Нова пошта втратила посилку" and "Магазин більше не відстежує посилку" (a parcel without an end)

**What happened.** The shop cannot follow a parcel any further, so its order waits for a person:

- *Lost:* Nova Poshta reports it destroyed, on the way to the customer or back to us.
- *No longer tracked:* it is unfinished after 60 days, or Nova Poshta no longer finds its waybill
  (the return one included).

Until somebody acts, a card order is not refunded, and a cash-on-delivery order counts towards the
customer's limit of open orders.

**What to do.**

1. Ask Nova Poshta about the waybill (the number is on the order's page) and claim compensation if
   they lost it. Tell the customer.
2. If the customer did not get the parcel and will not, press "Закрити посилку" on the order and
   write what happened. A card order is refunded automatically, and the customer gets an email. A
   cash-on-delivery order is closed; nothing was paid, and **no email is sent**.
3. If the goods came back, add them to the stock by hand after checking them. If they are lost, change
   nothing: they left the stock when the parcel did.

**If the customer did get the parcel, do not close it:** a card order would be refunded. There is no
button for this case yet. The order stays "відправлено"; tell a developer.

**A parcel destroyed soon after you handed it over** is handled the same way, also when the shop never
saw it on its way: the order becomes "відправлено" and its goods leave the stock. The customer has had
no email about the parcel yet, so do tell them.

**No "Закрити посилку" button after "no longer tracked", and the order is still being packed:** the
parcel was never handed over. Delete the waybill; nothing is missing from the stock.

## "Розбіжність виплат" (payouts differ)

**What happened.** The daily payout check (06:00 Kyiv, for the previous day) compared a
provider's successful payments with the ones the shop marked paid, and they differ. Refunded
payments are left out on both sides. Up to 50 differences are listed; a developer has the full
list (the log line "Payouts differ").

- *"оплачено у провайдера, у магазині не зараховано"*: the provider took money the shop did not
  record. Look the payment up in the provider's cabinet: if it belongs to an order, the webhook
  and reconciliation missed it (ask a developer); if the shop refunded it, the refund never
  reached the provider (see "Повернення коштів не вдалося").
- *"у магазині оплачено, у провайдера немає"*: the shop marked a payment paid that the provider
  does not list. **Do not ship the order until this is explained.** The usual cause is a test
  token or sandbox keys in production; a fake provider URL is another.
- *"різні суми"*: both list it with different amounts. First look for a part refunded in the
  provider's cabinet (see "Повернено лише частину оплати"). Otherwise ask a developer: amounts are
  checked on every webhook, so this is a bug.
- *A dash (—) instead of the provider's sum*, with "оплачено у провайдера" or "різні суми": the provider
  sent a sum the shop cannot read. Look the payment up in the cabinet.

If a provider does not answer, the check is retried; out of retries, a "Фонова задача не
виконалася" alert names `payments.check_payouts`. A day that was not checked, for this or because the
worker was down, is checked again by the next daily runs, for a week. An alert can therefore be about
an older day: it names the day.

## "Накладну не створено" (no waybill)

**What happened.** An order being packed has no Nova Poshta waybill, and nobody was watching:

- *"не прийняла дані"* (`refused`): Nova Poshta refused it, usually one of a bulk request. The
  order's page says why, when Nova Poshta gave a reason we know.
- *"не відповідала добу"* (`gave_up`): the shop tried for 24 hours without an answer and stopped.

**What to do.** Open the order in the admin, correct what the page names (the parcel's size or
weight), and create the waybill again. If Nova Poshta refuses the customer's name or phone, call
the customer: staff cannot change those yet, so the order has to be cancelled and placed again.
After `gave_up`, check first that Nova Poshta works again. The shop never asked it for this waybill,
or knows that none was made, so there is no other one to look for.

## "Фонова задача не виконалася" (a job ran out of retries)

**What happened.** A background job (a receipt draft, a refund, reconciliation…) failed on
every attempt and will not run again. At most one such email per job type per hour: if many fail
together (a provider outage), one email stands for all of them.

**What to do.**

1. Note the job name and ID from the alert, and ask a developer to look at the logs by job ID.
2. Most failures are a provider being down for hours. Once it is back, a developer can run the
   failed jobs again (kept for 30 days): see "Run a failed job again" below.
3. Job names and what they affect:
   - `catalog.make_photo_sizes`: a product's or category's photo cannot be read, is over 50
     megapixels, or stopped the worker, or the photo storage was down. Such a photo is still shown as it
     was uploaded; the log names its file. Save it again as an ordinary JPEG, smaller if it is huge, and
     replace it in the admin. After an outage the next run makes up for it.
   - `fiscalization.issue_missing_receipts`, `fiscalization.report_missing_receipts`: the hourly
     and the morning search for missing receipts failed itself. The next run tries again; if the
     alert comes back, ask a developer. The receipt jobs themselves (`issue_sale_receipt`,
     `issue_excess_sale_receipt`, `issue_return_receipt`) send no such alert: see "Досі не видано
     фіскальні чеки" above.
   - `fiscalization.register_cod_draft`: a COD order's waybill has no receipt draft at Checkbox,
     so no receipt will come when the parcel is collected. Ask a developer to retry the job; if
     the parcel is already collected, issue the receipt by hand (receipt section above).
   - `fiscalization.record_cod_receipt`: a COD parcel was collected a day ago and Checkbox has not
     issued its receipt. Check the draft in Checkbox's "Експрес-накладні" list: if it is still
     "створено", issue the receipt by hand and delete the draft there.
     The shop goes on looking every 6 hours and records a receipt that comes from the draft
     (`fiscalization.record_late_cod_receipts`). It cannot see one issued separately by hand, and
     while it is looking, the order page has no button to record it: keep the fiscal code with your
     own records. If that order is refunded later, issue the return receipt by hand too.
   - `fiscalization.drop_cod_draft_cancelled`, `fiscalization.drop_cod_draft_returned`: a draft for
     a cancelled or returned parcel is still at Checkbox; delete it in the cabinet.
   - `payments.find_outside_refunds`: the hourly look for refunds made in the provider's cabinet. The
     next run tries again; if the alert comes back, ask a developer.
   - `payments.refund`: a refund is waiting; the daily catch-up also picks it up.
   - `shipping.create_waybill` sends no such alert (#477): the shop goes on trying every 15 minutes
     for 24 hours (`shipping.retry_waybills`), then sends "Накладну не створено" with the order
     number (section above). To send the parcel another way sooner, delete the waiting waybill in
     the admin first.
   - `shipping.sync_directory`: the nightly copy of Nova Poshta's branches. Checkout goes on with the
     branches it has. If the log says "would close too many points", Nova Poshta's answer called more
     than 20% of them gone or closed, so the shop closed none. Ask a developer to run
     `pnpm --filter @shop/api shipping:sync` and, if it fails again, to compare a few branches with
     Nova Poshta's site: they may have renamed a status. Until it is fixed, a customer can choose a
     branch that has closed.
   - `shipping.track_parcels`: Nova Poshta did not answer, or some parcels could not be updated. The
     others were. The next run, at most 2 hours later, tries again; if the alert comes back, ask a
     developer to look in the log for "Could not track a parcel".
   - `fiscalization.close_shift`: the shift stayed open; close it in the Checkbox cabinet.

### Run a failed job again (developers)

Fix the cause first. The worker must be running. In the API image (as a one-off task with the
worker's `REDIS_URL`), and locally `pnpm --filter @shop/api retry-failed-jobs`, which reads the root
`.env`:

```sh
node dist/platform/queue/retry-failed-jobs.main.js                        # only lists them
node dist/platform/queue/retry-failed-jobs.main.js --id <job id>          # one job; the ID is in the alert
node dist/platform/queue/retry-failed-jobs.main.js --name payments.refund # every failed job of a kind
```

Each job gets all its attempts again, and a new alert comes if it fails again. Jobs check the
current state before they act (ADR 0018), so one whose work is done by now does nothing. A receipt
issued by hand must first be **recorded on its order** ("Чек видано вручну"): its job then does nothing.
**Do not run a receipt job again while its hand-made receipt is not recorded:** the customer would get
two. Never change the queues in Redis by hand.

### Redis lost its data (developers)

After a failover, a crash or an emptied Redis, jobs that were waiting may be gone: a receipt, a refund
or an email does not come. The events behind them are still in Postgres. In the API image, or
locally with `pnpm --filter @shop/api requeue-events`:

```sh
node dist/platform/outbox/requeue-events.main.js --since 2026-12-27T14:30:00+02:00        # only counts
node dist/platform/outbox/requeue-events.main.js --since 2026-12-27T14:30:00+02:00 --yes  # queues them again
```

- Take a time **6 hours before Redis failed**, at most 24 hours ago. A job that keeps failing, such as a
  receipt while Checkbox is down, waits up to 5 hours and 41 minutes for its last try, and it is lost too.
- **First record receipts issued by hand** on their orders, as above.
- Finished work is not repeated. While the events are queued, the worker's log may say once that
  events "are not being published".
- Scheduled jobs need nothing: the running worker puts missing schedules back within 5 minutes.

A failed `notifications` job sends no alert: if email itself is failing, an alert email would fail
too. The email is not lost. The shop tries again every hour for 3 days (`notifications.send_late_emails`),
staff alerts included, so alerts may arrive hours late: check first whether the problem still
exists. Password reset links are given up after 1 hour and email confirmations after 24 hours; the
customer asks for a new one.

If emails stop arriving, ask a developer to look in the logs for "Email is still failing" and the
error's name: a paused SES account, a missing DNS record and missing permissions are fixed in AWS,
and the waiting emails then go out within the hour. "Emails not sent within 3 days" means they
were closed; `email_messages` shows them as `failed` with the reason `gave_up`, for 90 days.

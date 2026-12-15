# Vendor docs

Notes from the official documentation of every external API the shop calls. Integrations are
written from these files, never from memory (CLAUDE.md). Each file names its source pages and
the date they were read; re-read the source when a file is older than the integration you are
changing.

Each file covers only what the shop uses, with short verbatim quotes where exact wording
matters (signatures, amounts, statuses). Anything the docs leave open is listed under "Unclear
in the docs" and checked against the vendor's sandbox, not guessed.

| Vendor | File | Used for | Read on |
|---|---|---|---|
| Have I Been Pwned | [hibp/pwned-passwords.md](hibp/pwned-passwords.md) | Breached-password check (ADR 0012) | 2026-12-01 |
| monobank (plata by mono) | [monobank/acquiring.md](monobank/acquiring.md) | Card payments: invoices, webhooks, status, refunds, statement | 2026-12-08, additions 2026-12-15 |
| LiqPay | [liqpay/checkout.md](liqpay/checkout.md) | Card payments: checkout, callbacks, status, refunds, payment archive | 2026-12-08, additions 2026-12-15 |
| Nova Poshta | [nova-poshta/api.md](nova-poshta/api.md) | Directory, waybills, tracking. Partial: built from the live API; waybill and tracking pages still to come from the portal | 2026-12-15 |
| Checkbox | [checkbox/api.md](checkbox/api.md) | Fiscal receipts: shifts, sale and return receipts | 2026-12-15 |
| Amazon SES | [aws/ses.md](aws/ses.md) | Transactional email, bounces and complaints | 2026-12-15 |
| Mailpit | [mailpit/send-api.md](mailpit/send-api.md) | Local email catcher (development only) | 2026-12-15 |

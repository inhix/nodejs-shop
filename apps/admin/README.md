# @shop/admin

Staff-facing Next.js app (App Router). It only renders UI and calls the API through
`@shop/api-client`; no business logic lives here. See ADR 0008.

## Sign-in

Staff only (#324). Accounts come from the `create-admin` command (`docs/runbooks/first-admin.md`).
The session code is shared with the storefront in `@shop/next-session` (ADR 0012):

- `/login` posts to a server action that calls `POST /auth/login` and keeps the token in the
  httpOnly `__Host-session` cookie. A customer's new session is ended at once
  (`POST /auth/logout`) and never kept; they see `/no-access`.
- `src/proxy.ts` sends every page except `/login`, `/no-access` and `/health` to
  `/login?next=…` without a session cookie, and keeps the cookie in step with the API session.
- Each staff page and its layout call `requireStaff()` (one `GET /me` per request): an ended
  session goes to `/login?expired=1` ("сесія закінчилась"), a customer to `/no-access`. The API
  still decides every call (403 `forbidden` for customers).
- Every staff account needs a second factor (ADR 0037). After the password, `/second-factor` asks for
  a code from the app, or a recovery code; `/second-factor/set-up` has an account without one set it
  up. `requireStaff()` sends every session that has not passed it to one of them; the API refuses its
  staff calls anyway (403 `second_factor_required` or `second_factor_setup_required`).
- `__Host-had-session` (set at sign-in, cleared at sign-out) lets the proxy say the session ended
  when the browser has already dropped an expired session cookie.

In development the storefront and the admin both run on `127.0.0.1`, and cookies do not depend
on the port, so the two apps share one session cookie there: signing in to one signs in to the
other. In production they have their own hosts.

Network restriction in AWS comes with the infrastructure work; until then, never deploy this app
anywhere reachable from the internet.

## Run

```sh
pnpm dev                          # repo root: API, storefront and admin (3002 by default)
pnpm --filter @shop/admin dev     # admin only, on http://127.0.0.1:3002
pnpm --filter @shop/admin test
```

The dev server loads the repo root `.env`. Production builds and the Docker image never read
a `.env` file.

## Configuration

Validated with Zod when the server starts (`src/instrumentation.ts`). On invalid values the
process prints the variable names (never the values) and exits with code 1.

| Variable           | Required | Notes                                                                                             |
| ------------------ | -------- | ------------------------------------------------------------------------------------------------- |
| `API_URL`          | yes      | `http(s)://` URL of the API, used on the server only                                              |
| `ASSETS_BASE_URL`  | yes      | Where images are served from, as on the API: pages may show images from its origin (ADR 0027)     |
| `IMAGE_UPLOAD_URL` | no       | Where the browser sends image files, when that is another origin: in AWS the bucket's own address |

## Search engines

Every response carries `X-Robots-Tag: noindex, nofollow`, and pages also have a `robots`
noindex meta tag.

## UI

Ukrainian only, without locale routing (ADR 0025). The copy lives in `messages/uk.json` and goes
through next-intl (`src/i18n/request.ts`), so another language needs no change to the
components. Components and the theme come from `@shop/ui` (shadcn/ui, see its README):
`src/app/globals.css` imports Tailwind and then `@shop/ui/styles.css`.

## Errors and lost answers

- `error.tsx` (one inside the staff frame, one outside), `global-error.tsx` and `not-found.tsx` are in
  Ukrainian (#477). An action whose answer is lost between the browser and this app ends on the error
  page too, so it says that the action may have worked.
- A form with typed text keeps it instead: `keepingTyped` (`src/staff/lost-answer.ts`) turns a lost
  answer into the form's `unavailable` result. It does not load the page again, so that message tells
  staff to do it. These forms need JavaScript.
- After an answer the focus goes to the refused field, or to the result when the button that sent the
  form is gone (`useAnswerFocus`, `src/staff/use-answer-focus.ts`): forms on the order page and
  the waybills for several orders.

## Endpoints

- `/login`, `/no-access`: sign-in, and the page for an account that is not staff.
- `/second-factor`: the code after the password; `?recovery=1` asks for a recovery code instead.
- `/security`: one's own second factor (#467), `src/second-factor/`: turn it on, move it to another
  phone, get new recovery codes, see how many are left. The key and the codes exist only in the page's memory: never in a
  URL, a cookie or a log. `qrcode.react` draws the QR code in the browser. This page needs
  JavaScript; signing in does not.
- `/`: the overview (#493), `src/overview/`: `GET /admin/overview`'s counts, each a link to the list it
  counts, and fabric that is running out. Only administrators see today's sales.
- `/attention`: everything that waits for a person (#477), `src/attention/`: `GET /admin/attention`,
  the longest waiting first; each row says what is wrong and opens its order. `/orders` says "all
  done" only when this list is empty too (`all-done.ts`).
- `/reports`: sales by day and the best sellers (#494), `src/reports/`, for administrators. The bars are plain
  HTML; the table under them has the same numbers.
- `/orders`: the orders list (#418), `src/orders/`. It opens on the orders waiting for staff
  (`NEEDS_ACTION`); `?view=all` shows every order. The address holds the filters: `status`,
  `method`, `from` and `to` (Kyiv days, both included), `q` (an exact number, phone or email) and
  `cursor`; a value that makes no sense is ignored.
- `/orders/{id}`: one order (#421): what is wrong with it (`order-problems.ts`), items,
  customer, pickup point, waybill, payments, refunds, receipts and history with who did each step.
  The shop's own failure codes are explained; a provider's are shown as they are. An unknown order
  is a 404. The buttons (#428) follow the API's `allowedActions`; `order-actions.ts` runs them and
  loads the page again after any answer from the API. `missing-buttons.ts` says why a button staff may
  look for is not there (#477). The address keeps the list it was opened from (`list=`), so "До списку
  замовлень" leads back to the same filters and page. The
  customer's section shows active cash-on-delivery blocks and changes them (#429); the
  waybill section creates and deletes the Nova Poshta waybill (#436; locally against the fake,
  `docs/runbooks/nova-poshta-sandbox.md`).
- `/categories`: the category tree (#442), `src/categories/`. Dragging (`src/staff/sortable-list.tsx`,
  on dnd-kit, #450) and "вище" / "нижче" work on the list as it is when used, and `PUT /admin/categories/order` saves a parent's whole order in one step.
  `/categories/new` and `/categories/<id>` create, change, move and delete one (#443),
  and set its photo: the browser sends the file straight to storage (ADR 0015, #444).
- `/products`: every product, newest first (#454), `src/products/`: photo, category, price range,
  stock and status. The address holds the filters: `q` (part of the Ukrainian name or a SKU),
  `category` (an ID, subcategories included), `status` and `cursor`. `/products/new` keeps a
  draft with its first variant; `/products/<id>` changes texts, category, status and address, or
  deletes it (#455). Going on sale without a photo or stock is asked about, not refused. The same form
  holds the fabric details and the sample price (#456, ADR 0033, ADR 0034). Variants and their stock
  have forms of their own (#465); each form keeps the version its user has seen (`useSeen`). Photos (#466) go
  straight to storage like a category's, several at a time, and are put in order like categories.
- `/waybills`: orders by where their waybill stands (#438), `src/waybills/`. `?view=` is `none` (the
  default), `ready`, `attention` or `moving`, the API's `waybill` filter. The first list is also a form that asks for up to 50
  waybills at once (#439): sizes once for all, a weight for each order to include. A weight over 30 kg
  is taken for grams (`HEAVY_KG`): the order's own page asks to confirm it, this form refuses it.
- `/discounts`: discount codes, newest first (#487), `src/discounts/`, with `q` (part of the code) and
  `state` (`on` or `off`). One label says whether a code works now (`discount-state.ts`).
  `/discounts/new` and `/discounts/<id>` create, change and delete one. Dates are Kyiv days, the last
  one included. A used code keeps its value and can only be turned off.
- `/searches`: what customers often search for and what staff hide (#488, ADR 0035),
  `src/searches/`. Hiding takes one press, and one more brings it back.
- `/users`: accounts, newest first (#481), `src/users/`, for administrators only: other staff do not
  get the link, and the API refuses them. `view=customers` shows customers instead of staff; `q`
  is words of the email or the name. `/users/<id>` (#482) shows the account and its latest five
  orders, and changes the role, ends every session or removes a lost second factor, each after a
  question. A new employee registers in the shop and confirms the email first; there are no
  invitations.
- `GET /health/live`: liveness for the Docker `HEALTHCHECK`, no dependencies.

## Docker

Built from the repo root: `docker build -f apps/admin/Dockerfile -t shop-admin .`
Next.js standalone output, non-root `node` user, listens on port 3000 in the container.

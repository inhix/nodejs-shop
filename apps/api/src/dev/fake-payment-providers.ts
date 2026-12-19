import { createHash, createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Local stand-ins for monobank and LiqPay, for development only (#179, decision 1): the API's
 * `MONOBANK_API_URL` and `LIQPAY_API_URL` point here, and a payment page here sends correctly
 * signed webhooks to the API. Never imported by the app; `docs/runbooks/payment-sandbox.md`.
 *
 * - monobank (`/monobank`): `invoice/create`, `invoice/remove`, `invoice/status`, `statement`
 *   (#297), `invoice/cancel` (a full refund, #255) and `pubkey` as in
 *   docs/vendor/monobank/acquiring.md. Webhooks are signed with a key pair made at startup; the
 *   API fetches its public half from `pubkey`, as from monobank.
 * - LiqPay (`/liqpay`): the `api/3/checkout` form and `api/request` status, refund and reports
 *   (#297), as in docs/vendor/liqpay/checkout.md. Callbacks are signed with the same private
 *   key as the API uses, so both must read the same `LIQPAY_PRIVATE_KEY`.
 *
 * State is in memory: restarting forgets every invoice.
 */

export interface FakeProvidersOptions {
  /** Where this server is reached, e.g. `http://127.0.0.1:3009`; used in page links. */
  readonly baseUrl: string;
  /** LiqPay's key pair as the API has it; LiqPay is off without both. */
  readonly liqpayPublicKey?: string;
  readonly liqpayPrivateKey?: string;
  /**
   * monobank's merchant token as the API sends it (`X-Token`); a request with another one is
   * refused 403, as monobank does (#198 L21). Unset: any token is taken.
   */
  readonly monobankToken?: string;
  /** Where messages go; the CLI prints them. */
  readonly log?: (line: string) => void;
}

/** What a payment page can make happen. */
export const SIMULATED_OUTCOMES = ['success', 'failure', 'processing', 'expired'] as const;
type Outcome = (typeof SIMULATED_OUTCOMES)[number];

interface MonobankInvoice {
  readonly invoiceId: string;
  readonly amount: number;
  readonly ccy: number;
  readonly reference: string;
  readonly destination: string;
  readonly webHookUrl: string | undefined;
  readonly redirectUrl: string | undefined;
  readonly createdDate: string;
  /** When the page stops taking payment (`validity`); after it, the invoice is `expired`. */
  readonly expiresAt: number | undefined;
  status: string;
  modifiedDate: string;
  failureReason?: string;
  errCode?: string;
  removed: boolean;
}

/**
 * monobank's times have whole seconds (`2019-08-24T14:15:22Z` in its docs), so two updates can
 * share one, as the API must handle (#181 G3, #198 L21).
 */
function monobankTime(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

interface LiqpayPayment {
  readonly orderId: string;
  readonly paymentId: number;
  /** Decimal hryvnias as LiqPay received them. */
  readonly amount: string;
  readonly currency: string;
  readonly description: string;
  readonly serverUrl: string | undefined;
  readonly resultUrl: string | undefined;
  readonly createDate: number;
  status: string | undefined;
  endDate: number;
}

type Handler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;

export function createFakePaymentProviders(options: FakeProvidersOptions): Handler {
  const log = options.log ?? (() => undefined);
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const monobankKey = Buffer.from(publicKey.export({ type: 'spki', format: 'pem' })).toString(
    'base64',
  );
  const invoices = new Map<string, MonobankInvoice>();
  const liqpayPayments = new Map<string, LiqpayPayment>();
  let nextLiqpayId = 1_000_000;

  const liqpaySign = (data: string) => {
    const key = options.liqpayPrivateKey ?? '';
    return createHash('sha3-256')
      .update(key + data + key)
      .digest('base64');
  };

  // ---- monobank ------------------------------------------------------------------------------

  function monobankBody(invoice: MonobankInvoice): Record<string, unknown> {
    return {
      invoiceId: invoice.invoiceId,
      status: invoice.status,
      amount: invoice.amount,
      ccy: invoice.ccy,
      finalAmount: invoice.status === 'success' ? invoice.amount : 0,
      createdDate: invoice.createdDate,
      modifiedDate: invoice.modifiedDate,
      reference: invoice.reference,
      destination: invoice.destination,
      // Kept on the invoice, so `invoice/status` answers them too, as monobank's does.
      ...(invoice.failureReason !== undefined && { failureReason: invoice.failureReason }),
      ...(invoice.errCode !== undefined && { errCode: invoice.errCode }),
    };
  }

  /** An unpaid invoice past its validity is expired, as monobank reports it. */
  function current(invoice: MonobankInvoice): MonobankInvoice {
    const open = invoice.status === 'created' || invoice.status === 'processing';
    if (open && invoice.expiresAt !== undefined && Date.now() > invoice.expiresAt) {
      invoice.status = 'expired';
      invoice.modifiedDate = monobankTime(new Date(invoice.expiresAt));
    }
    return invoice;
  }

  async function monobankOutcome(invoice: MonobankInvoice, outcome: Outcome): Promise<string> {
    invoice.status = outcome;
    if (outcome === 'failure') {
      invoice.failureReason = 'Simulated decline';
      invoice.errCode = '59';
    }
    // Whole seconds, so two updates in one second share a time, as with the real monobank.
    invoice.modifiedDate = monobankTime(new Date());
    // monobank sends no webhook for expiry (its docs); reconciliation finds it.
    if (outcome === 'expired') return 'expired: monobank sends no webhook, reconciliation finds it';
    return monobankNotify(invoice);
  }

  function monobankNotify(invoice: MonobankInvoice): Promise<string> {
    if (invoice.webHookUrl === undefined) return Promise.resolve('no webHookUrl: nothing sent');
    const body = JSON.stringify(monobankBody(invoice));
    const signature = createSign('SHA256').update(body).sign(privateKey).toString('base64');
    return deliver(invoice.webHookUrl, {
      headers: { 'content-type': 'application/json', 'x-sign': signature },
      body,
    });
  }

  async function monobank(
    path: string,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<Answered> {
    const url = new URL(path, 'http://fake');
    const token = request.headers['x-token'];
    if (
      url.pathname.startsWith('/api/') &&
      options.monobankToken !== undefined &&
      token !== options.monobankToken
    ) {
      // As monobank answers a wrong or missing `X-Token` (docs/vendor/monobank, #198 L21).
      return json(response, 403, { errCode: 'FORBIDDEN', errText: 'forbidden' });
    }
    if (request.method === 'GET' && url.pathname === '/api/merchant/pubkey') {
      return json(response, 200, { key: monobankKey });
    }
    if (request.method === 'POST' && url.pathname === '/api/merchant/invoice/create') {
      const body = (await readJson(request)) as Record<string, unknown> | undefined;
      const info = (body?.merchantPaymInfo ?? {}) as Record<string, unknown>;
      if (typeof body?.amount !== 'number' || typeof info.reference !== 'string') {
        return json(response, 400, { errCode: 'BAD_REQUEST', errText: 'amount and reference' });
      }
      const invoiceId = `fake-${randomUUID()}`;
      const now = monobankTime(new Date());
      const validity = typeof body.validity === 'number' ? body.validity : undefined;
      invoices.set(invoiceId, {
        invoiceId,
        amount: body.amount,
        ccy: typeof body.ccy === 'number' ? body.ccy : 980,
        reference: info.reference,
        destination: typeof info.destination === 'string' ? info.destination : '',
        webHookUrl: typeof body.webHookUrl === 'string' ? body.webHookUrl : undefined,
        redirectUrl: typeof body.redirectUrl === 'string' ? body.redirectUrl : undefined,
        createdDate: now,
        modifiedDate: now,
        expiresAt: validity === undefined ? undefined : Date.now() + validity * 1_000,
        status: 'created',
        removed: false,
      });
      log(`monobank: invoice ${invoiceId} for ${String(body.amount)} kopiykas`);
      return json(response, 200, {
        invoiceId,
        pageUrl: `${options.baseUrl}/monobank/pay/${invoiceId}`,
      });
    }
    if (request.method === 'POST' && url.pathname === '/api/merchant/invoice/remove') {
      const body = (await readJson(request)) as { invoiceId?: unknown } | undefined;
      const invoice = invoices.get(String(body?.invoiceId));
      if (invoice === undefined) return json(response, 404, { errCode: 'NOT_FOUND' });
      invoice.removed = true;
      return json(response, 200, {});
    }
    if (request.method === 'POST' && url.pathname === '/api/merchant/invoice/cancel') {
      // A full refund (no `amount`): `success` at once, then the `reversed` webhook (#255).
      const body = (await readJson(request)) as { invoiceId?: unknown } | undefined;
      const invoice = invoices.get(String(body?.invoiceId));
      if (invoice === undefined) return json(response, 404, { errCode: 'NOT_FOUND' });
      if (invoice.status !== 'success') {
        return json(response, 400, { errCode: 'BAD_REQUEST', errText: 'nothing to refund' });
      }
      invoice.status = 'reversed';
      invoice.modifiedDate = monobankTime(new Date());
      void monobankNotify(invoice).then((result) => {
        log(`monobank: ${invoice.invoiceId} refunded: ${result}`);
      });
      return json(response, 200, {
        status: 'success',
        createdDate: invoice.modifiedDate,
        modifiedDate: invoice.modifiedDate,
      });
    }
    if (request.method === 'GET' && url.pathname === '/api/merchant/statement') {
      // Paid and refunded invoices in the period, newest first, as monobank lists them (#297).
      const from = Number(url.searchParams.get('from')) * 1000;
      const to = Number(url.searchParams.get('to') ?? Date.now() / 1000) * 1000;
      const list = [...invoices.values()]
        .filter((invoice) => invoice.status === 'success' || invoice.status === 'reversed')
        .filter((invoice) => {
          const at = Date.parse(invoice.modifiedDate);
          return at >= from && at <= to;
        })
        .sort((a, b) => Date.parse(b.modifiedDate) - Date.parse(a.modifiedDate))
        .map((invoice) => ({
          invoiceId: invoice.invoiceId,
          reference: invoice.reference,
          status: 'success',
          amount: invoice.amount,
          profitAmount: invoice.amount,
          ccy: invoice.ccy,
          date: invoice.modifiedDate,
          paymentScheme: 'full',
          ...(invoice.status === 'reversed' && {
            cancelList: [{ amount: invoice.amount, ccy: invoice.ccy, date: invoice.modifiedDate }],
          }),
        }));
      return json(response, 200, { list });
    }
    if (request.method === 'GET' && url.pathname === '/api/merchant/invoice/status') {
      const invoice = invoices.get(url.searchParams.get('invoiceId') ?? '');
      if (invoice === undefined) return json(response, 404, { errCode: 'NOT_FOUND' });
      return json(response, 200, monobankBody(current(invoice)));
    }
    const pay = /^\/pay\/([^/]+)$/.exec(url.pathname);
    const invoice = pay === null ? undefined : invoices.get(decodeURIComponent(pay[1] ?? ''));
    if (invoice !== undefined && request.method === 'GET') {
      return html(
        response,
        payPage({
          title: `monobank: ${invoice.destination}`,
          amount: `${(invoice.amount / 100).toFixed(2)} UAH`,
          status: invoice.removed ? `${invoice.status} (removed by the shop)` : invoice.status,
          action: `${options.baseUrl}/monobank/pay/${invoice.invoiceId}`,
        }),
      );
    }
    if (invoice !== undefined && request.method === 'POST') {
      const outcome = await readOutcome(request);
      if (outcome === undefined) return json(response, 400, { error: 'unknown outcome' });
      const result = await monobankOutcome(invoice, outcome);
      log(`monobank: ${invoice.invoiceId} → ${outcome}: ${result}`);
      return done(response, invoice.redirectUrl, result);
    }
    return json(response, 404, { errCode: 'NOT_FOUND' });
  }

  // ---- LiqPay --------------------------------------------------------------------------------

  function liqpayData(payment: LiqpayPayment): Record<string, unknown> {
    return {
      public_key: options.liqpayPublicKey,
      version: 7,
      action: 'pay',
      order_id: payment.orderId,
      payment_id: payment.paymentId,
      status: payment.status,
      amount: Number(payment.amount),
      currency: payment.currency,
      description: payment.description,
      create_date: payment.createDate,
      end_date: payment.endDate,
      // A decline, as the sandbox reports it to a status request (#149).
      ...(payment.status === 'try_again' && {
        err_code: 'limit',
        err_description: 'Limit is exceeded',
      }),
      // Personal data as LiqPay sends it, so the API's filtering is exercised too.
      sender_first_name: 'Тест',
      sender_card_mask2: '424242*42',
      ip: '203.0.113.7',
    };
  }

  async function liqpayOutcome(payment: LiqpayPayment, outcome: Outcome): Promise<string> {
    // LiqPay reports no expiry (ADR 0019): the API marks the attempt expired itself.
    if (outcome === 'expired') return 'expired: LiqPay reports none, reconciliation expires it';
    payment.endDate = Math.max(Date.now(), payment.endDate + 1);
    if (outcome === 'failure') {
      // As the sandbox does (2026-12-12, #149, #234): a declined card becomes `try_again` with no
      // callback, and the page stays open for another card. Only a status request shows it.
      payment.status = 'try_again';
      return 'declined: try_again, no callback (as LiqPay); reconciliation finds it';
    }
    payment.status = outcome;
    return liqpayNotify(payment);
  }

  function liqpayNotify(payment: LiqpayPayment): Promise<string> {
    if (payment.serverUrl === undefined) return Promise.resolve('no server_url: nothing sent');
    const data = Buffer.from(JSON.stringify(liqpayData(payment))).toString('base64');
    return deliver(payment.serverUrl, {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ data, signature: liqpaySign(data) }).toString(),
    });
  }

  /** `data` from a signed form, or a reason it was refused. */
  function verifiedLiqpay(form: URLSearchParams): Record<string, unknown> | string {
    const data = form.get('data') ?? '';
    if (options.liqpayPrivateKey === undefined) return 'LIQPAY_PRIVATE_KEY is not set here';
    if (form.get('signature') !== liqpaySign(data)) return 'invalid_signature';
    try {
      const params = JSON.parse(Buffer.from(data, 'base64').toString('utf8')) as Record<
        string,
        unknown
      >;
      return params.public_key === options.liqpayPublicKey ? params : 'public_key_mismatch';
    } catch {
      return 'invalid_data';
    }
  }

  async function liqpay(
    path: string,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<Answered> {
    const url = new URL(path, 'http://fake');
    if (request.method === 'POST' && url.pathname === '/api/3/checkout') {
      const params = verifiedLiqpay(new URLSearchParams(await readText(request)));
      if (typeof params === 'string') return html(response, errorPage(params), 400);
      const orderId = String(params.order_id);
      if (!liqpayPayments.has(orderId)) {
        const now = Date.now();
        liqpayPayments.set(orderId, {
          orderId,
          paymentId: (nextLiqpayId += 1),
          amount: String(params.amount),
          currency: String(params.currency),
          description: String(params.description),
          serverUrl: typeof params.server_url === 'string' ? params.server_url : undefined,
          resultUrl: typeof params.result_url === 'string' ? params.result_url : undefined,
          createDate: now,
          // LiqPay knows no payment until the customer acts on its page (sandbox, #177).
          status: undefined,
          endDate: now,
        });
        log(`liqpay: checkout for order_id ${orderId}, ${String(params.amount)} UAH`);
      }
      response.writeHead(303, { location: `${options.baseUrl}/liqpay/pay/${orderId}` });
      response.end();
      return true;
    }
    if (request.method === 'POST' && url.pathname === '/api/request') {
      const params = verifiedLiqpay(new URLSearchParams(await readText(request)));
      if (typeof params === 'string') {
        return json(response, 200, { result: 'error', status: 'error', err_code: params });
      }
      const payment = liqpayPayments.get(String(params.order_id));
      if (params.action === 'refund' && payment?.status === 'success') {
        // A full refund: reversed at once, with its callback (#255).
        payment.status = 'reversed';
        payment.endDate = Math.max(Date.now(), payment.endDate + 1);
        void liqpayNotify(payment).then((result) => {
          log(`liqpay: ${payment.orderId} refunded: ${result}`);
        });
        return json(response, 200, {
          result: 'ok',
          payment_id: payment.paymentId,
          status: 'reversed',
          wait_amount: false,
        });
      }
      if (params.action === 'reports') {
        // The payment archive, as the sandbox answers it (#297): `{ result: 'success', data }`.
        const from = Number(params.date_from ?? 0);
        const to = Number(params.date_to ?? Date.now());
        const data = [...liqpayPayments.values()]
          .filter((entry) => entry.status !== undefined)
          .filter((entry) => entry.endDate >= from && entry.endDate <= to)
          .map((entry) => liqpayData(entry));
        return json(response, 200, { result: 'success', data });
      }
      if (params.action !== 'status' || payment?.status === undefined) {
        return json(response, 200, {
          result: 'error',
          status: 'error',
          err_code: 'payment_not_found',
        });
      }
      return json(response, 200, { result: 'ok', ...liqpayData(payment) });
    }
    const pay = /^\/pay\/([^/]+)$/.exec(url.pathname);
    const payment = pay === null ? undefined : liqpayPayments.get(decodeURIComponent(pay[1] ?? ''));
    if (payment !== undefined && request.method === 'GET') {
      return html(
        response,
        payPage({
          title: `LiqPay: ${payment.description}`,
          amount: `${payment.amount} ${payment.currency}`,
          status: payment.status ?? 'not paid yet',
          action: `${options.baseUrl}/liqpay/pay/${payment.orderId}`,
        }),
      );
    }
    if (payment !== undefined && request.method === 'POST') {
      const outcome = await readOutcome(request);
      if (outcome === undefined) return json(response, 400, { error: 'unknown outcome' });
      const result = await liqpayOutcome(payment, outcome);
      log(`liqpay: ${payment.orderId} → ${outcome}: ${result}`);
      return done(response, payment.resultUrl, result);
    }
    return json(response, 404, { result: 'error', err_code: 'not_found' });
  }

  return async (request, response) => {
    const path = request.url ?? '/';
    try {
      if (path.startsWith('/monobank/')) await monobank(path.slice(9), request, response);
      else if (path.startsWith('/liqpay/')) await liqpay(path.slice(7), request, response);
      else json(response, 404, { error: 'Use /monobank/... or /liqpay/...' });
    } catch (error) {
      log(`fake providers: ${error instanceof Error ? error.message : String(error)}`);
      json(response, 500, { error: 'fake provider failed' });
    }
  };
}

/** Posts a webhook and says how the API answered. */
async function deliver(
  url: string,
  init: { headers: Record<string, string>; body: string },
): Promise<string> {
  try {
    const answer = await fetch(url, {
      method: 'POST',
      ...init,
      signal: AbortSignal.timeout(10_000),
    });
    return `webhook answered ${String(answer.status)}`;
  } catch (error) {
    return `webhook not delivered: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function readText(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  try {
    return JSON.parse(await readText(request)) as unknown;
  } catch {
    return undefined;
  }
}

/** The outcome from a page's form, or from `?outcome=` for scripts. */
async function readOutcome(request: IncomingMessage): Promise<Outcome | undefined> {
  const query = new URL(request.url ?? '/', 'http://fake').searchParams.get('outcome');
  const value = query ?? new URLSearchParams(await readText(request)).get('outcome');
  return SIMULATED_OUTCOMES.find((outcome) => outcome === value);
}

/** Responses return `true`: the request was answered. */
type Answered = true;

function json(response: ServerResponse, status: number, body: unknown): Answered {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
  return true;
}

function html(response: ServerResponse, body: string, status = 200): Answered {
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
  response.end(body);
  return true;
}

/** Back to the shop like the real page, or the result for scripts without a return URL. */
function done(response: ServerResponse, returnUrl: string | undefined, result: string): Answered {
  if (returnUrl === undefined) return json(response, 200, { result });
  response.writeHead(303, { location: returnUrl, 'x-fake-result': result });
  response.end();
  return true;
}

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${String(c.charCodeAt(0))};`);
}

function payPage(page: { title: string; amount: string; status: string; action: string }) {
  const buttons = SIMULATED_OUTCOMES.map(
    (outcome) => `<button name="outcome" value="${outcome}">${outcome}</button>`,
  ).join(' ');
  return `<!doctype html><meta charset="utf-8"><title>${escape(page.title)}</title>
<body style="font-family:system-ui;max-width:32rem;margin:3rem auto">
<p><strong>Fake payment page</strong> (development only, no money moves)</p>
<h1>${escape(page.title)}</h1><p>${escape(page.amount)}, now: ${escape(page.status)}</p>
<form method="POST" action="${escape(page.action)}">${buttons}</form></body>`;
}

function errorPage(reason: string) {
  return `<!doctype html><meta charset="utf-8"><title>Refused</title>
<p>The fake LiqPay refused this checkout: <code>${escape(reason)}</code>.</p>`;
}

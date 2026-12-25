import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { z } from 'zod';

import { testPdf } from './test-pdf.js';

/**
 * A local stand-in for Nova Poshta, for development only (#435): the API's `NOVA_POSHTA_API_URL`
 * points here, so waybills can be tried without a key and without creating real ones. Never
 * imported by the app; `docs/runbooks/nova-poshta-sandbox.md`.
 *
 * - `/v2.0/json/`: `Counterparty.save`, `InternetDocument.save` and `delete`, and
 *   `getStatusDocuments`, answering as in docs/vendor/nova-poshta/api.md. Every other method is
 *   refused, the directory too: a shop using the fake keeps the pickup points it has.
 * - `/orders/print…`: labels and waybills to print (#440), as plain test PDFs.
 * - `/`: a page that lists the waybills, moves their parcels, and chooses what happens to the
 *   next waybill.
 *
 * State is in memory: restarting forgets every waybill.
 */
export interface FakeNovaPoshtaOptions {
  /** After a parcel moved, e.g. to ask the worker to track parcels now. */
  readonly onMoved?: () => Promise<void>;
  /** Where messages go; the CLI prints them. */
  readonly log?: (line: string) => void;
}

/** What happens to the next waybill; after it, waybills are created again. */
export const NEXT_WAYBILL = {
  create: 'створити',
  refuse: 'відмовити',
  lose_answer: 'створити, але не відповісти',
  unavailable: 'бути недоступною',
} as const;
type Next = keyof typeof NEXT_WAYBILL;

/** Codes and texts from docs/vendor/nova-poshta/api.md. */
const REFUSED = { code: '20000300434', error: 'RecipientsPhone invalid format' };
const NOT_CYRILLIC = {
  code: '20000201110',
  error: 'Payer type Recipient is unavailable. Make Recipient data Cyrillic',
};
const NO_COD_AT_LOCKERS = {
  code: '20000200032',
  error: 'AfterpaymentOnGoodsCost is disabled for Postomat NovaPoshta',
};
const ALREADY_DELETED = { code: '20002102170', error: 'Document already deleted' };
const PROCESSED = { code: '30001302604', error: 'EW was created. Unable to delete document' };

/** Where a parcel is: the tracking code and text, the button that brings it there, and from where. */
const STAGES = {
  created: {
    code: '1',
    text: 'Відправник самостійно створив цю накладну, але ще не надав до відправки',
    button: '',
    from: [],
  },
  // By the sender before it is handed over; on this page, what tracking says of a waybill gone later.
  deleted: { code: '2', text: 'Видалено', button: 'Накладна зникла', from: ['in_transit'] },
  in_transit: {
    code: '5',
    text: 'Відправлення прямує до міста одержувача',
    button: 'Здати у відділення',
    from: ['created'],
  },
  arrived: {
    code: '7',
    text: 'Прибув на відділення',
    button: 'Прибула',
    from: ['in_transit'],
  },
  collected: {
    code: '9',
    text: 'Відправлення отримано',
    button: 'Покупець забрав',
    from: ['arrived'],
  },
  refused: {
    code: '103',
    text: 'Відмова від отримання',
    button: 'Покупець відмовився',
    from: ['arrived'],
  },
  lost: {
    code: '124',
    text: 'Знищено внаслідок ворожої атаки',
    button: 'Втрачена',
    from: ['in_transit'],
  },
} as const satisfies Record<
  string,
  { code: string; text: string; button: string; from: readonly string[] }
>;
type Stage = keyof typeof STAGES;
const STAGE_NAMES = Object.keys(STAGES) as Stage[];

interface Waybill {
  readonly ref: string;
  readonly number: string;
  readonly description: string;
  readonly recipient: string;
  /** Payment control in hryvnias, for cash on delivery. */
  readonly afterpayment: string | undefined;
  /** The waybill this one brings back, after a refusal. */
  readonly returnOf: string | undefined;
  returnNumber?: string;
  stage: Stage;
}

const requestSchema = z.object({
  modelName: z.string(),
  calledMethod: z.string(),
  methodProperties: z.record(z.string(), z.unknown()),
});
const text = z.string().min(1);
const recipientSchema = z.object({ LastName: text, FirstName: text, Phone: text });
const waybillSchema = z.object({
  Description: text,
  Cost: z.string().regex(/^\d+$/),
  Weight: z.string().refine((value) => Number(value) >= 0.1),
  Sender: text,
  SenderAddress: text,
  Recipient: text,
  RecipientAddress: text,
  ContactRecipient: text,
  RecipientsPhone: text,
  // Only a locker parcel carries it.
  OptionsSeat: z.array(z.unknown()).optional(),
  AfterpaymentOnGoodsCost: z.string().optional(),
});
const deleteSchema = z.object({ DocumentRefs: text });
const trackSchema = z.object({ Documents: z.array(z.object({ DocumentNumber: text })).max(100) });

type Handler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;

export function createFakeNovaPoshta(options: FakeNovaPoshtaOptions = {}): Handler {
  const log = options.log ?? (() => undefined);
  const contacts = new Map<string, string>();
  /** By number, newest last. */
  const waybills = new Map<string, Waybill>();
  let next: Next = 'create';
  let lastNumber = 0;

  /** 14 digits from the clock, so a restarted fake does not repeat a number the shop has. */
  function newNumber(): string {
    lastNumber = Math.max(lastNumber + 1, Date.now() % 10_000_000_000);
    return `2045${String(lastNumber).padStart(10, '0')}`;
  }

  function add(waybill: Omit<Waybill, 'ref' | 'number' | 'stage'>, stage: Stage): Waybill {
    const added = { ...waybill, ref: randomUUID(), number: newNumber(), stage };
    waybills.set(added.number, added);
    return added;
  }

  function saveRecipient(properties: unknown): Answer {
    const recipient = recipientSchema.safeParse(properties);
    if (!recipient.success) return refuse(invalid(recipient.error));
    const ref = randomUUID();
    contacts.set(ref, `${recipient.data.LastName} ${recipient.data.FirstName}`);
    return succeed([
      { Ref: randomUUID(), ContactPerson: { success: true, data: [{ Ref: ref }], errors: [] } },
    ]);
  }

  function saveWaybill(properties: unknown): Answer {
    const wanted = waybillSchema.safeParse(properties);
    if (!wanted.success) return refuse(invalid(wanted.error));
    const { data } = wanted;
    const recipient = contacts.get(data.ContactRecipient);
    // A contact registered before a restart is unknown here: nothing to check it against.
    if (recipient !== undefined && !/^[\p{Script=Cyrillic}\s'’ʼ-]+$/u.test(recipient)) {
      return refuse(NOT_CYRILLIC);
    }
    if (data.OptionsSeat !== undefined && data.AfterpaymentOnGoodsCost !== undefined) {
      return refuse(NO_COD_AT_LOCKERS);
    }
    const outcome = next;
    next = 'create';
    if (outcome === 'refuse') return refuse(REFUSED);
    if (outcome === 'unavailable') return 'unavailable';
    const waybill = add(
      {
        description: data.Description,
        recipient: recipient ?? '?',
        afterpayment: data.AfterpaymentOnGoodsCost,
        returnOf: undefined,
      },
      'created',
    );
    log(`waybill ${waybill.number} created: ${waybill.description}`);
    if (outcome === 'lose_answer') return 'no answer';
    return succeed([
      {
        Ref: waybill.ref,
        IntDocNumber: waybill.number,
        CostOnSite: '90',
        EstimatedDeliveryDate: inTwoDays(),
        TypeDocument: 'InternetDocument',
      },
    ]);
  }

  function deleteWaybill(properties: unknown): Answer {
    const wanted = deleteSchema.safeParse(properties);
    if (!wanted.success) return refuse(invalid(wanted.error));
    const waybill = [...waybills.values()].find(({ ref }) => ref === wanted.data.DocumentRefs);
    if (waybill === undefined || waybill.stage === 'deleted') return refuse(ALREADY_DELETED);
    if (waybill.stage !== 'created') return refuse(PROCESSED);
    waybill.stage = 'deleted';
    log(`waybill ${waybill.number} deleted`);
    return succeed([{ Ref: waybill.ref }]);
  }

  function track(properties: unknown): Answer {
    const wanted = trackSchema.safeParse(properties);
    if (!wanted.success) return refuse(invalid(wanted.error));
    return succeed(
      wanted.data.Documents.map(({ DocumentNumber }) => {
        const waybill = waybills.get(DocumentNumber);
        if (waybill === undefined) {
          return { Number: DocumentNumber, StatusCode: '3', Status: 'Номер не знайдено' };
        }
        return {
          Number: waybill.number,
          StatusCode: STAGES[waybill.stage].code,
          Status: STAGES[waybill.stage].text,
          LastCreatedOnTheBasisNumber: waybill.returnNumber ?? '',
        };
      }),
    );
  }

  const METHODS: Readonly<Record<string, (properties: unknown) => Answer>> = {
    'CounterpartyGeneral.save': saveRecipient,
    'InternetDocumentGeneral.save': saveWaybill,
    'InternetDocumentGeneral.delete': deleteWaybill,
    'TrackingDocumentGeneral.getStatusDocuments': track,
  };

  async function api(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const call = requestSchema.safeParse(parseJson(await readText(request)));
    const method = call.success ? `${call.data.modelName}.${call.data.calledMethod}` : '';
    const run = METHODS[method];
    const answer =
      call.success && run !== undefined
        ? run(call.data.methodProperties)
        : refuse({ code: '', error: `The fake Nova Poshta has no ${method || 'such method'}` });
    if (answer === 'no answer') {
      // The connection drops after the work was done: the shop cannot know the number.
      request.socket.destroy();
      return;
    }
    if (answer === 'unavailable') {
      response.writeHead(503).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
  }

  /** Our guess where the docs are silent: a waybill it does not know gets a page, not a PDF. */
  function print(pathname: string, response: ServerResponse): void {
    const numbers = pathname.match(/\d{14}/g) ?? [];
    const known = numbers.every(
      (number) => (waybills.get(number)?.stage ?? 'deleted') !== 'deleted',
    );
    if (numbers.length === 0 || !known) {
      response.writeHead(200, { 'content-type': 'text/html' }).end('<p>Not found</p>');
      return;
    }
    const layout = pathname.includes('printMarking85x85')
      ? 'six to A4'
      : pathname.includes('printMarking100x100')
        ? '100 x 100 mm'
        : 'A4';
    log(`printed ${numbers.join(', ')} (${layout})`);
    response
      .writeHead(200, { 'content-type': 'application/pdf' })
      .end(testPdf(numbers.map(labelLines), layout));
  }

  /** Latin letters and digits only: the PDF's built-in font has no Cyrillic. */
  function labelLines(number: string): string[] {
    const order = /\d+/.exec(waybills.get(number)?.description ?? '')?.[0] ?? '?';
    return ['TEST, NOT A REAL LABEL', number, `Order ${order}`];
  }

  async function move(number: string, stage: Stage): Promise<boolean> {
    const waybill = waybills.get(number);
    if (waybill === undefined || !movesFrom(waybill).includes(stage)) return false;
    waybill.stage = stage;
    if (stage === 'refused') {
      // A refused parcel travels back on a waybill of its own.
      const { description, recipient } = waybill;
      const back = { description, recipient, afterpayment: undefined, returnOf: number };
      waybill.returnNumber = add(back, 'in_transit').number;
    }
    log(`waybill ${number}: ${STAGES[stage].text}`);
    await options.onMoved?.();
    return true;
  }

  return async (request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://fake');
    if (request.method === 'POST' && pathname === '/v2.0/json/') {
      await api(request, response);
      return;
    }
    if (request.method === 'GET' && pathname.startsWith('/orders/print')) {
      print(pathname, response);
      return;
    }
    if (request.method === 'GET' && pathname === '/') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page([...waybills.values()].reverse(), next));
      return;
    }
    if (request.method === 'POST' && (pathname === '/next' || pathname === '/move')) {
      const form = new URLSearchParams(await readText(request));
      const to = form.get('to');
      let known: boolean;
      if (pathname === '/next') {
        const chosen = nextNames().find((name) => name === to);
        if (chosen !== undefined) next = chosen;
        known = chosen !== undefined;
      } else {
        const stage = STAGE_NAMES.find((name) => name === to);
        known = stage !== undefined && (await move(form.get('number') ?? '', stage));
      }
      if (known) response.writeHead(303, { location: '/' }).end();
      else response.writeHead(400, { 'content-type': 'text/plain' }).end('Not possible now');
      return;
    }
    response.writeHead(404).end();
  };
}

/** The stages a parcel can go to now. One on its way back cannot be refused again. */
function movesFrom({ stage, returnOf }: Waybill): Stage[] {
  const moves = STAGE_NAMES.filter((to) => (STAGES[to].from as readonly string[]).includes(stage));
  return returnOf === undefined ? moves : moves.filter((to) => to !== 'refused');
}

interface Envelope {
  readonly success: boolean;
  readonly data: readonly unknown[];
  readonly errors: readonly string[];
  readonly errorCodes: readonly string[];
}

type Answer = Envelope | 'no answer' | 'unavailable';

const REST = { warnings: [], info: [], messageCodes: [], warningCodes: [], infoCodes: [] };

const succeed = (data: readonly unknown[]): Envelope => ({
  success: true,
  data,
  errors: [],
  errorCodes: [],
  ...REST,
});

const refuse = ({ code, error }: { code: string; error: string }): Envelope => ({
  success: false,
  data: [],
  errors: [error],
  errorCodes: code === '' ? [] : [code],
  ...REST,
});

const invalid = (error: z.ZodError) => ({
  code: '',
  error: `${error.issues.map((issue) => issue.path.join('.')).join(', ')} is not specified`,
});

const nextNames = () => Object.keys(NEXT_WAYBILL) as Next[];

/** Nova Poshta's date, `дд.мм.рррр`. */
function inTwoDays(): string {
  const date = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat('uk-UA', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Europe/Kyiv',
  }).format(date);
}

async function readText(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}

function escape(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${String(c.charCodeAt(0))};`);
}

function page(waybills: readonly Waybill[], next: Next): string {
  const choices = nextNames()
    .map(
      (name) =>
        `<button name="to" value="${name}"${name === next ? ' disabled' : ''}>${NEXT_WAYBILL[name]}</button>`,
    )
    .join(' ');
  const rows = waybills.map((waybill) => {
    const buttons = movesFrom(waybill).map((to) => {
      const label = waybill.returnOf !== undefined && to === 'collected' ? 'Магазин забрав' : '';
      return `<button name="to" value="${to}">${label || STAGES[to].button}</button>`;
    });
    const about = [
      waybill.description,
      waybill.recipient,
      waybill.afterpayment === undefined ? '' : `післяплата ${waybill.afterpayment} грн`,
      waybill.returnOf === undefined ? '' : `повернення за ${waybill.returnOf}`,
    ].filter((part) => part !== '');
    return `<li><p><strong>${waybill.number}</strong> · ${escape(about.join(' · '))}<br>${STAGES[waybill.stage].text}</p>
<form method="POST" action="/move"><input type="hidden" name="number" value="${waybill.number}">${buttons.join(' ')}</form></li>`;
  });
  return `<!doctype html><html lang="uk"><meta charset="utf-8"><title>Несправжня Нова пошта</title>
<body style="font-family:system-ui;max-width:44rem;margin:3rem auto;padding:0 1rem">
<h1>Несправжня Нова пошта</h1><p>Лише для розробки: справжніх накладних тут немає.</p>
<h2>З наступною накладною</h2><p>Зараз: <strong>${NEXT_WAYBILL[next]}</strong></p>
<form method="POST" action="/next">${choices}</form>
<h2>Накладні</h2>${rows.length === 0 ? '<p>Ще немає.</p>' : `<ul>${rows.join('')}</ul>`}</body></html>`;
}

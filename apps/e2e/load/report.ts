import { cpus, totalmem } from 'node:os';

/** The parts of k6's summary the report uses. */
export interface Summary {
  readonly metrics: Readonly<
    Record<
      string,
      {
        readonly values: Readonly<Record<string, number>>;
        readonly thresholds?: Readonly<Record<string, { readonly ok: boolean }>>;
      }
    >
  >;
}

export interface SlowQuery {
  readonly calls: number;
  readonly meanMs: number;
  readonly maxMs: number;
  /** Percent of all database time in the scenario. */
  readonly share: number;
  readonly query: string;
}

export interface Measured {
  readonly name: string;
  readonly summary: Summary;
  readonly queries: readonly SlowQuery[];
}

const ms = (value: number | undefined) => String(Math.round(value ?? 0));

/** `http_req_duration{name:GET /store/products}`, `limited{scenario:customers_10}`. */
const TAGGED = /^(?<metric>\w+)\{(?:name|scenario):(?<tag>.+)\}$/;

/** k6 gives them in no order; `customers_10` comes before `customers_100`. */
function sorted(metrics: Summary['metrics']): [string, Summary['metrics'][string]][] {
  return Object.entries(metrics).sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }));
}

function routeRows({ metrics }: Summary): string[] {
  return sorted(metrics).flatMap(([key, { values, thresholds = {} }]) => {
    const tagged = TAGGED.exec(key)?.groups;
    if (tagged?.metric !== 'http_req_duration' || !values.count) return [];
    const target = /^p\(95\)<(\d+)$/.exec(Object.keys(thresholds)[0] ?? '')?.[1];
    const met = Object.values(thresholds).every(({ ok }) => ok);
    const verdict = target === undefined ? '-' : `${target} ms: ${met ? 'met' : 'missed'}`;
    const times = [values.med, values['p(95)'], values['p(99)'], values.max].map(ms).join(' | ');
    return [`| \`${tagged.tag ?? ''}\` | ${String(values.count)} | ${times} | ${verdict} |`];
  });
}

/** Counters and rates a scenario judges itself by, such as "exactly one order placed". */
function otherRows({ metrics }: Summary): string[] {
  return sorted(metrics).flatMap(([key, { values, thresholds }]) => {
    if (key.startsWith('http_req_duration') || thresholds === undefined) return [];
    const [rule = '', result] = Object.entries(thresholds)[0] ?? [];
    const limited = TAGGED.exec(key)?.groups;
    if (limited?.metric === 'limited') {
      const refused = String(values.passes ?? 0);
      const share = ((values.rate ?? 0) * 100).toFixed(1);
      return [`- ${limited.tag ?? ''} behind one address: ${refused} requests refused (${share}%)`];
    }
    const verdict = result?.ok === true ? 'met' : 'missed';
    return [`- ${key}: ${String(values.count ?? 0)} (${rule}: ${verdict})`];
  });
}

function section({ name, summary, queries }: Measured): string {
  const rate = summary.metrics.http_reqs?.values.rate ?? 0;
  const rows = routeRows(summary);
  return [
    `## ${name}`,
    `${rate.toFixed(0)} requests a second on average.`,
    otherRows(summary).join('\n'),
    rows.length === 0
      ? ''
      : [
          '| Request | Count | Median ms | 95% ms | 99% ms | Slowest ms | Target for 95% |',
          '|---|---|---|---|---|---|---|',
          ...rows,
        ].join('\n'),
    [
      '| Share of database time | Calls | Average ms | Slowest ms | Query |',
      '|---|---|---|---|---|',
      ...queries.map(
        (q) =>
          `| ${String(q.share)}% | ${String(q.calls)} | ${String(q.meanMs)} | ${String(q.maxMs)} | \`${q.query.replaceAll('|', '\\|')}\` |`,
      ),
    ].join('\n'),
  ]
    .filter((part) => part !== '')
    .join('\n\n');
}

export function report(
  measured: readonly Measured[],
  { customers, seconds }: { customers: string; seconds: string },
): string {
  const memory = Math.round(totalmem() / 1024 ** 3);
  return [
    `Measured on ${new Date().toISOString().slice(0, 10)}: ${cpus()[0]?.model ?? 'unknown processor'}, ${String(cpus().length)} cores, ${String(memory)} GB, Node ${process.version}. ${customers} customers at once, ${seconds} seconds per scenario.`,
    ...measured.map(section),
    '',
  ].join('\n\n');
}

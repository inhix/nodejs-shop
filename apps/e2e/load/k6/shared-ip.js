/**
 * Mobile operators put many customers behind one address, where the limits per IP (ADR 0014)
 * count them as one. Groups of 10 to 100 customers, one group after the other, each behind its
 * own address: how many of their requests are refused? A refusal is a result here, not a failure.
 */
import exec from 'k6/execution';

import { browse, order } from './flows.js';
import { customer, summaryTrendStats } from './shop.js';

export { handleSummary } from './shop.js';

const GROUPS = [10, 25, 50, 100];
const seconds = Number(__ENV.SECONDS);

export const options = {
  scenarios: Object.fromEntries(
    GROUPS.map((size, index) => [
      `customers_${size}`,
      {
        executor: 'constant-vus',
        vus: size,
        duration: `${seconds}s`,
        startTime: `${index * (seconds + 30)}s`,
        gracefulStop: '30s',
      },
    ]),
  ),
  thresholds: {
    unexpected_answers: ['count==0'],
    ...Object.fromEntries(
      GROUPS.map((size) => [`limited{scenario:customers_${size}}`, ['rate>=0']]),
    ),
  },
  summaryTrendStats,
};

export default function shop() {
  const group = GROUPS.findIndex((size) => exec.scenario.name === `customers_${size}`);
  const who = customer(10 + group, exec.scenario.iterationInTest);
  who.ip = `10.${100 + group}.0.1`;
  who.mayBeLimited = true;
  if (Math.random() < 0.8) browse(null, who);
  else order(null, who);
}

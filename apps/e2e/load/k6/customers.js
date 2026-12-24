/**
 * Customers going about their business at the same time: one flow alone (`FLOW=browse`,
 * `suggest`, `cart` or `checkout`), or `mixed`, as on a busy day: most only look around.
 */
import { summaryTrendStats, thresholds } from './shop.js';

export { browse, fillCart, order, suggest } from './flows.js';
export { handleSummary } from './shop.js';

const FLOWS = {
  browse: { browse: 1 },
  suggest: { suggest: 1 },
  cart: { fillCart: 1 },
  checkout: { order: 1 },
  mixed: { browse: 0.6, suggest: 0.2, fillCart: 0.1, order: 0.1 },
};

const customers = Number(__ENV.CUSTOMERS);

export const options = {
  scenarios: Object.fromEntries(
    Object.entries(FLOWS[__ENV.FLOW]).map(([flow, share]) => [
      flow,
      {
        executor: 'ramping-vus',
        exec: flow,
        startVUs: 0,
        stages: [
          { duration: '10s', target: Math.round(customers * share) },
          { duration: `${__ENV.SECONDS}s`, target: Math.round(customers * share) },
        ],
        gracefulRampDown: '30s',
        gracefulStop: '30s',
      },
    ]),
  ),
  thresholds,
  summaryTrendStats,
};

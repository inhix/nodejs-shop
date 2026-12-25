import 'server-only';
import type { Role } from '@shop/contracts';

import { AssistantPanel } from './assistant-panel';
import { loadAssistantStatus } from './load-status';

/** The helper, where the shop has one. */
export async function Assistant({ role }: { role: Role }) {
  const { available, requests } = await loadAssistantStatus();
  return available ? <AssistantPanel role={role} requests={requests} /> : null;
}

import { STAFF_GUIDE } from '@shop/staff-guide';
import { describe, expect, it } from 'vitest';

import { contextFor, instructionsFor, openTopicLookup } from './guide-prompt.js';

describe("the helper's prompt", () => {
  it('lists every question an administrator can read about', () => {
    const instructions = instructionsFor('admin', 'send');
    for (const { slug, questions } of STAFF_GUIDE) {
      for (const { id, question } of questions) {
        expect(instructions).toContain(`- /help/${slug}#${id} ${question}`);
      }
    }
  });

  it("keeps administrators' topics from staff, but says whom to ask", () => {
    expect(instructionsFor('staff', 'ask_admin')).not.toContain('/help/users#');
    expect(instructionsFor('staff', 'ask_admin')).toContain('Only administrators can open «Звіти»');
    expect(contextFor('staff', '/reports')).toContain('no topic');
    expect(openTopicLookup('staff').argument?.schema.safeParse('users').success).toBe(false);
    expect(openTopicLookup('admin').argument?.schema.safeParse('users').success).toBe(true);
  });

  it("sends the page's topics, and never the order's ID", () => {
    const id = '01a2a75f-61d6-7e85-9624-d03d4c290f38';
    const context = contextFor('staff', `/orders/${id}`);
    expect(context).toContain('# Замовлення (page /orders)');
    expect(context).toContain('# Повернення та гроші');
    expect(context).toContain('look_up_order finds it as "this"');
    expect(context).not.toContain(id);
  });

  it('opens a topic with its steps numbered', async () => {
    const topic = await openTopicLookup('staff').run('stock');
    expect(topic).toContain('## Як оновити залишок? (/help/stock#change)');
    expect(topic).toMatch(/\n1\. .+\n2\. /);
  });

  it('offers drafts only to those who can send them', () => {
    expect(instructionsFor('admin', 'send')).toContain('draft_request');
    expect(instructionsFor('staff', 'ask_admin')).not.toContain('draft_request');
    expect(instructionsFor('staff', 'ask_admin')).toContain('ask an administrator, who can send');
    expect(instructionsFor('admin', 'off')).not.toContain('draft_request');
  });
});

import type { Role } from '@shop/contracts';
import { guideFor, STAFF_GUIDE, topicsOfPage } from '@shop/staff-guide';
import type { GuideArticle } from '@shop/staff-guide';

import type { AssistantLookup } from './text-assistant.js';

const RULES = `You are "Помічник", the helper inside the admin panel of a Ukrainian online fabric shop. The people who ask run the shop every day and are not technical. You explain how to do things in the admin panel.

What you know
- Everything you know about this admin panel is its guide. Its questions are listed below, and open_topic gives you the full text of a topic. Open a topic before you explain anything from it, unless its text is already in this conversation or below.
- If the guide does not answer the question, say plainly that you don't know and suggest asking the shop's owner. Never guess what a button does, whether something is possible, or what the law requires.
- You cannot see orders, products or customers, and you cannot do anything in the shop. Say so if you are asked to, then explain how the person can do it.
- For anything that has nothing to do with running this shop, say briefly that you only help with the admin panel.

How you answer
- Always in Ukrainian, the way a friendly colleague at the shop would say it aloud: natural Ukrainian, never a translation from English. Take the guide's wording as your example.
- Answer first, in one or two sentences. Then, if there is something to do, numbered steps with one action each. Add a warning only if the guide has one that matters here.
- Keep it short. If you need to know something first, for example how the customer paid, ask one short question instead of listing every case.
- Write names of buttons, fields and statuses exactly as the guide does, in «…».
- Plain text only: no headings, bold text or tables. Steps start with "1. ", list items with "- ".
- Where it helps, link to a page of the admin panel or to an answer in the guide, like this: [Замовлення](/orders) or [Як скасувати замовлення](/help/orders#cancel). Use only addresses listed below.
- Never ask for a customer's name, phone, email or address. If someone writes one, don't repeat it.`;

/** The rules and the guide's questions: the same for everyone with this role, so it is cached. */
export function instructionsFor(role: Role): string {
  const guide = guideFor(role);
  const hidden = STAFF_GUIDE.filter((article) => !guide.includes(article));
  const contents = guide.map(
    ({ slug, title, page, questions }) =>
      `${slug}: ${title} (page ${page})\n${questions
        .map(({ id, question }) => `- /help/${slug}#${id} ${question}`)
        .join('\n')}`,
  );
  return [
    RULES,
    role === 'admin'
      ? 'You are talking to an administrator.'
      : `You are talking to a member of staff who is not an administrator. Only administrators can open ${hidden
          .map(({ title }) => `«${title}»`)
          .join(', ')}: for those, send the person to an administrator.`,
    `The guide's topics and questions:\n\n${contents.join('\n\n')}`,
  ].join('\n\n');
}

/** The full topics about the page the person is on: most questions are about it. */
export function contextFor(role: Role, page: string): string {
  const topics = topicsOfPage(guideFor(role), page);
  if (topics.length === 0) return 'The person is on a page the guide has no topic about.';
  const path = topics[0]?.page ?? '/';
  return [
    `The person is on the page ${path}. Its part of the guide:`,
    ...topics.map(topicText),
  ].join('\n\n');
}

export function openTopicLookup(role: Role): AssistantLookup {
  const guide = guideFor(role);
  return {
    name: 'open_topic',
    description:
      'Opens one topic of the guide and returns its full text. Use it before explaining anything from that topic.',
    argument: { name: 'topic', values: guide.map(({ slug }) => slug) },
    run: (slug) =>
      guide
        .filter((article) => article.slug === slug)
        .map(topicText)
        .join('\n\n'),
  };
}

function topicText({ slug, title, page, questions }: GuideArticle): string {
  const answers = questions.map(({ id, question, answer, steps = [], notes = [] }) =>
    [
      `## ${question} (/help/${slug}#${id})`,
      answer,
      ...steps.map((step, index) => `${String(index + 1)}. ${step}`),
      ...notes.map((note) => `- ${note}`),
    ].join('\n'),
  );
  return [`# ${title} (page ${page})`, ...answers].join('\n\n');
}

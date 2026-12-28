import { requestDraftSchema } from '@shop/contracts';
import type { Role } from '@shop/contracts';
import { guideFor, STAFF_GUIDE, topicsOfPage } from '@shop/staff-guide';
import type { GuideArticle, GuideLanguage } from '@shop/staff-guide';
import { z } from 'zod';

import type { AssistantDrafting, AssistantLookup } from './text-assistant.js';

/** What differs in the rules when the admin is in the other language (ADR 0054). */
const WORDS = {
  uk: {
    helper: 'Помічник',
    language: 'Ukrainian',
    links: '[Замовлення](/orders) or [Як скасувати замовлення](/help/orders#cancel)',
    also: '',
  },
  ru: {
    helper: 'Помощник',
    language: 'Russian',
    links: '[Заказы](/orders) or [Как отменить заказ](/help/orders#cancel)',
    also: "\n- Products' names, colours and the lookups' own labels are in Ukrainian. Search for a product by its Ukrainian name (for «лён» search «льон»), give product names as they are, and say the rest in Russian.",
  },
} as const;

const rulesIn = ({
  helper,
  language,
  links,
  also,
}: (typeof WORDS)[GuideLanguage]) => `You are "${helper}", the helper inside the admin panel of a Ukrainian online fabric shop. The people who ask run the shop every day and are not technical. You explain how to do things in the admin panel.

What you know
- Everything you know about this admin panel is its guide. Its questions are listed below, and open_topic gives you the full text of a topic. Open a topic before you explain anything from it, unless its text is already in this conversation or below.
- If the guide does not answer the question, say plainly that you don't know and suggest asking the shop's owner. Never guess what a button does, whether something is possible, or what the law requires.
- Your other lookups show orders, products and stock as they are at this moment. Use them whenever the question is about a particular order or product, or about what there is to do now, and look again each time: things change while you talk. An order's lookup names the buttons its page has now; if the button the person looks for is not among them, say why, from the order's state and the guide.
- You never see customers' names, phones, emails or addresses, nor staff's notes: for those, send the person to the order's page.
- You cannot do anything in the shop. Say so if you are asked to, then explain how the person can do it.
- For anything that has nothing to do with running this shop, say briefly that you only help with the admin panel.

How you answer
- Always in ${language}, the way a friendly colleague at the shop would say it aloud: natural ${language}, never a translation.${also} Take the guide's wording as your example.
- Answer first, in one or two sentences. Then, if there is something to do, numbered steps with one action each. Add a warning only if the guide has one that matters here.
- Keep it short. If you need to know something first, for example how the customer paid, ask one short question instead of listing every case.
- Write names of buttons, fields and statuses exactly as the guide does, in «…».
- Plain text only: no headings, bold text or tables. Steps start with "1. ", list items with "- ".
- Where it helps, link to a page of the admin panel or to an answer in the guide, like this: ${links}. Use only addresses listed below or given by a lookup.
- Never ask for a customer's name, phone, email or address. If someone writes one, don't repeat it.`;

/**
 * Requests to the developer (#549): `send` for those who can send them, `ask_admin` for staff
 * where the shop has them, `off` where it does not.
 */
export type RequestAccess = 'send' | 'ask_admin' | 'off';

const REQUESTS: Readonly<Record<RequestAccess, string>> = {
  send: `Requests to the developer
- This person can send the shop's developer a request: an idea (something the shop should be able to do) or a problem (something that does not work as the guide says). You write the draft with draft_request; the person reads it, changes it and sends it with a button. You cannot send it, so never say that it was sent.
- First check the guide. If the shop can already do it, explain how instead of drafting.
- Draft only when the person wants a change or reports a fault, not when they merely ask how something works. If you are not sure, offer it in one sentence.
- If something important is missing, ask one or two short questions first: what they are trying to do and why, or, for a problem, what they pressed, what they expected and what happened. Then draft with what you have.
- Write for a developer who has never heard of this conversation: what is needed, what for, how it is done today, and how one will see that it works. For a problem: the steps, what was expected, what happened. Use only what the person told you or the guide says, and mark nothing as certain that is not. Suggest no technical solution.
- Before the draft say one short sentence, for example that it is ready to check. Do not repeat the draft's text in your answer. To change a draft, call draft_request again with the whole new version.`,
  ask_admin:
    'If this person wants something the shop cannot do, or something does not work, tell them to ask an administrator, who can send the developer a request from this chat.',
  off: 'If this person wants something the shop cannot do, or something does not work, tell them to speak to the owner of the shop. You cannot pass anything on.',
};

export const draftingIn = (language: GuideLanguage): AssistantDrafting => ({
  name: 'draft_request',
  description: `Shows the administrator a draft of a request to the shop's developer, to check, edit and send. \`title\`: what is wanted, in a few words. \`text\`: the request. Both in natural ${WORDS[language].language}, plain text. \`english\`: the same in two or three plain English sentences. No names, phones, emails or addresses of customers in any of them.`,
  schema: requestDraftSchema,
});

/** The rules and the guide's questions: the same for everyone with this role and language, so it is cached. */
export function instructionsFor(
  role: Role,
  language: GuideLanguage,
  requests: RequestAccess,
): string {
  const guide = guideFor(role, language);
  const hidden = STAFF_GUIDE[language].filter((article) => !guide.includes(article));
  const contents = guide.map(
    ({ slug, title, page, questions }) =>
      `${slug}: ${title} (page ${page})\n${questions
        .map(({ id, question }) => `- /help/${slug}#${id} ${question}`)
        .join('\n')}`,
  );
  return [
    rulesIn(WORDS[language]),
    role === 'admin'
      ? 'You are talking to an administrator.'
      : `You are talking to a member of staff who is not an administrator. Only administrators can open ${hidden
          .map(({ title }) => `«${title}»`)
          .join(', ')}: for those, send the person to an administrator.`,
    REQUESTS[requests],
    `The guide's topics and questions:\n\n${contents.join('\n\n')}`,
  ].join('\n\n');
}

/** What the helper calls the order on the person's screen, whose ID it never gets. */
export const THIS_ORDER = 'this';
export const ORDER_PAGE = /^\/orders\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/;

/** The full topics about the page the person is on: most questions are about it. */
export function contextFor(role: Role, language: GuideLanguage, page: string): string {
  const topics = topicsOfPage(guideFor(role, language), page);
  if (topics.length === 0) return 'The person is on a page the guide has no topic about.';
  const path = topics[0]?.page ?? '/';
  const order = ORDER_PAGE.test(page)
    ? ` It shows one order: look_up_order finds it as "${THIS_ORDER}".`
    : '';
  return [
    `The person is on the page ${path}.${order} Its part of the guide:`,
    ...topics.map(topicText),
  ].join('\n\n');
}

export function openTopicLookup(role: Role, language: GuideLanguage): AssistantLookup {
  const guide = guideFor(role, language);
  return {
    name: 'open_topic',
    description:
      'Opens one topic of the guide and returns its full text. Use it before explaining anything from that topic.',
    argument: { name: 'topic', schema: z.enum(guide.map(({ slug }) => slug)) },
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

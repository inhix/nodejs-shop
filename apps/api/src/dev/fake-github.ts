import type { IncomingMessage, ServerResponse } from 'node:http';

import { z } from 'zod';

/**
 * A stand-in for GitHub's issues (#549, docs/vendor/github/issues-api.md), for development and
 * tests only. It keeps them in memory and shows each one as plain text.
 */

const issueSchema = z.object({
  title: z.string().min(1),
  body: z.string(),
  labels: z.array(z.string()),
});

export type FakeIssue = z.infer<typeof issueSchema>;

export function createFakeGithub() {
  const issues: FakeIssue[] = [];
  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const path = new URL(request.url ?? '/', 'http://fake').pathname;
    const repository = /^\/repos\/([\w.-]+\/[\w.-]+)\/issues$/.exec(path)?.[1];
    if (request.method === 'POST' && repository !== undefined) {
      if (!request.headers.authorization?.startsWith('Bearer ')) {
        json(response, 401, { message: 'Requires authentication' });
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const issue = issueSchema.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      if (!issue.success) {
        json(response, 422, { message: 'Validation Failed' });
        return;
      }
      const number = issues.push(issue.data);
      const url = `http://${request.headers.host ?? ''}/${repository}/issues/${String(number)}`;
      json(response, 201, { number, html_url: url });
      return;
    }
    const at = Number(/\/issues\/(\d+)$/.exec(path)?.[1] ?? '0');
    const shown = at === 0 ? undefined : issues[at - 1];
    const list = issues.map(({ title }, index) => `#${String(index + 1)} ${title}`).join('\n');
    const known = path === '/' || shown !== undefined;
    response.writeHead(known ? 200 : 404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end(
      shown === undefined
        ? `Fake GitHub (development only)\n\n${list}\n`
        : `#${String(at)} ${shown.title}\n[${shown.labels.join(', ')}]\n\n${shown.body}\n`,
    );
  };
  return { issues, handler };
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

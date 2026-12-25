# GitHub: creating an issue

Sources, read on 2026-12-25: https://docs.github.com/en/rest/issues/issues ("Create an issue"),
https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens,
https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens,
https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api,
https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax.
Short quotes below are verbatim.

Used by `apps/api/src/assistant/github-request-tracker.ts` (ADR 0039).

## Request

- `POST https://api.github.com/repos/{owner}/{repo}/issues`
- Headers: `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`,
  `X-GitHub-Api-Version: 2026-03-10`.
- Body: `title` (required), `body` (Markdown), `labels` (list of names). Others are not used.
- "Only users with push access can set labels for new issues. Labels are silently dropped
  otherwise." So the text of a request also says whether it is an idea or a problem.

## Answer

- `201` with `number` and `html_url`, among others.
- 400, 403, 404, 410 (issues are turned off), 422 (validation, "or the endpoint has been spammed"),
  503. Limits answer 403 or 429.
- There is no idempotency key: the same request twice makes two issues.

## Token

A fine-grained personal access token: Settings → Developer settings → Personal access tokens →
Fine-grained tokens. Repository access "Only select repositories", with the one repository;
repository permission **Issues: write**. It can be made without an expiry date, unless an
organization forbids that.

## Limits

5,000 requests an hour for a token, and "no more than 80 content-generating requests per minute and
no more than 500 content-generating requests per hour". Ours is 10 a day for each administrator.

## Text

`@name` notifies that person if they can read the repository; `#12` links an issue. We put an
invisible space after `@` and `#`, because the docs describe no way to turn this off.

## Unclear in the docs

- What happens with a label the repository does not have. Create `staff-idea` and `staff-problem`
  there first.
- The longest title and text. Ours are at most 120 and about 11,000 characters.
- Whether `User-Agent` is required: the pages above do not say. We send `shop-api`.
- Not yet tried with the real GitHub: everything was tested against `apps/api/src/dev/fake-github.ts`.

# Errors: where they are reported, and what to do

The API, the worker and both sites report unexpected errors to Sentry (ADR 0046). Reports hold no personal
data and no error messages, only the type and the place in the code.

## Turn it on

1. Make an account on [sentry.io](https://sentry.io) and choose the data region **European Union** while doing so: it
   cannot be changed later. The free plan has one person and 5,000 errors a month. Or run a compatible
   tool on your own server, for example Bugsink or GlitchTip.
2. Make one project, platform **Node.js**. Skip the setup steps it shows; the shop has them already.
3. Copy the project's **DSN** (**Settings → Client Keys**) into the setting `SENTRY_DSN` of all four programs, and
   the release's version into `SHOP_VERSION`. On AWS staging: `error_reports_dsn` in
   `infra/staging/terraform.tfvars`, then a release, which sets the version itself.
4. Under **Alerts**, keep the rule that emails you about each new issue.

The address can only send errors, not read them. If someone else has it, make a new one and disable the old.

## An error was reported

1. Look at the tags: `app` is the program, `route` or `job` is what it was doing, `release` is the version.
2. Look at the topmost place in the stack that is our own code. For the sites it is a place in the compiled
   files, which are hard to read: there, `route` and the next step help more.
3. Copy `requestId` and search the logs for it: the error's message is there, and all that happened before.
   A site's error has a `digest` instead, which its log shows too. Without either, search for the text and
   the time.
4. If money, receipts or parcels are involved: [money-problems.md](money-problems.md).
5. When it is fixed, mark it as resolved. Sentry writes again if it comes back.

The same error is sent at most once in ten minutes, so "3 events" can mean thousands.

**No reports at all** can also mean that sending fails. This makes one on purpose, in any program's container:

```sh
node -e '
const [, protocol, key, host, project] = /^(https?):\/\/(\w+)@(.+)\/(\d+)$/.exec(process.env.SENTRY_DSN);
const id = crypto.randomUUID().replaceAll("-", "");
const lines = [{ event_id: id }, { type: "event" }, { event_id: id, message: "Test", platform: "node" }];
fetch(`${protocol}://${host}/api/${project}/envelope/?sentry_version=7&sentry_key=${key}`, {
  method: "POST",
  body: lines.map((line) => JSON.stringify(line)).join("\n"),
}).then((answer) => console.log(answer.status));'
```

It must print `200`, and "Test" must appear in the project.

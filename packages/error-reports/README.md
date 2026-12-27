# @shop/error-reports

Sends unexpected errors of our servers to Sentry, or to a tool that understands its format
(ADR 0046). Used by the API, the worker and the server side of both sites, never by a browser.

- Without `SENTRY_DSN` it does nothing.
- **A report has only what finds the error:** its type, the place in our code, our own fixed text, the kind of
  page, the request ID and the version. An error's own message is never sent: it can quote what a customer
  typed. `onlyAllowed` rebuilds every report from a list, so nothing else leaves, whatever the library adds.
- The same error is sent once in ten minutes, so an outage does not use up the month's reports.

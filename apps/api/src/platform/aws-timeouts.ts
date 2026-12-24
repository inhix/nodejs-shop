/**
 * Request handler settings for an AWS SDK client, so no call can hang (#427 O2): the SDK's
 * defaults have no time limit. `answerMs` bounds the wait for an answer, and any silence while
 * its body arrives. Each of the SDK's attempts gets the full time.
 */
export function awsTimeouts(answerMs: number) {
  return {
    connectionTimeout: 2_000,
    requestTimeout: answerMs,
    // Without this the SDK only logs a warning after `requestTimeout` and keeps waiting.
    throwOnRequestTimeout: true,
    // `requestTimeout` stops counting at the response headers.
    socketTimeout: answerMs,
  } as const;
}

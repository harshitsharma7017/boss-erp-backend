/** Test setup: any call to a Google AI host or to Meta fails loudly, so no test reaches the real APIs. */
const BLOCKED = [
  'generativelanguage.googleapis.com',
  'aiplatform.googleapis.com',
  'graph.facebook.com',
];

const realFetch = globalThis.fetch;
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url =
    typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
  if (BLOCKED.some((h) => url.includes(h))) {
    return Promise.reject(new Error(`Blocked: tests must not call ${new URL(url).host}`));
  }
  return realFetch(input, init);
}) as typeof fetch;

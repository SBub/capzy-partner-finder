/**
 * Runs before every test file. A test may talk to this machine only (the local database); a request
 * to any other host fails the test with a clear message. So no test can ever call Companies House,
 * Google, OpenRouter, PostHog or a firm's website, with or without a key in the environment.
 * A test that needs such a service passes a made-up one to the code under test.
 */
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const realFetch = globalThis.fetch;

function hostOf(input: Parameters<typeof fetch>[0]): string {
  const url = typeof input === "string" || input instanceof URL ? String(input) : input.url;
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

globalThis.fetch = ((input, init) => {
  const host = hostOf(input);
  if (!LOCAL_HOSTS.has(host)) {
    // Also printed, because the code under test may catch the error and carry on.
    console.warn(`BLOCKED outside request to "${host}"`);
    return Promise.reject(
      new Error(
        `A test tried to reach "${host}". Tests never call an outside service: pass a made-up one.`,
      ),
    );
  }
  return realFetch(input, init);
}) as typeof fetch;

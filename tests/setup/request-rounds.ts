/**
 * Counts the requests a piece of code makes, and in how many rounds: requests sent side by side are one
 * round, a request that waits for the answer of another is in the next. Far from the database a page
 * takes about as long as its rounds, and unlike a time, a number of rounds is the same on every machine.
 *
 * Every request is held back until HOLD_MS after the first of its round, then all go at once. The local
 * database answers well within that time, so whatever needs an answer lands in the next round.
 */
const HOLD_MS = 100;

export async function countRequests<T>(
  work: () => Promise<T>,
): Promise<{ result: T; requests: number; rounds: number }> {
  const before = globalThis.fetch;
  let requests = 0;
  let rounds = 0;
  let release: Promise<void> | null = null;
  globalThis.fetch = (async (input, init) => {
    requests++;
    release ??= new Promise((resolve) =>
      setTimeout(() => {
        rounds++;
        release = null;
        resolve();
      }, HOLD_MS),
    );
    await release;
    return before(input, init);
  }) as typeof fetch;
  try {
    const result = await work();
    return { result, requests, rounds };
  } finally {
    globalThis.fetch = before;
  }
}

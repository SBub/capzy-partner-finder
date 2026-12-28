/** Small HTTP helper for the public sources: steady pace, timeout, retry with backoff. */

/** The source asked us to slow down and there is no time left in this step. Not a failure: try again later. */
export class RetryLater extends Error {}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Lets one request through every `minGapMs`. Requests wait in line, so the pace holds under load. */
export class Pacer {
  private next = 0;
  constructor(
    public minGapMs: number,
    private now: () => number = Date.now,
    private sleep: (ms: number) => Promise<void> = realSleep,
  ) {}
  /** How long the next caller would wait, in ms. */
  delay(): number {
    return Math.max(0, this.next - this.now());
  }
  async wait(): Promise<void> {
    const at = Math.max(this.now(), this.next);
    this.next = at + this.minGapMs;
    const ms = at - this.now();
    if (ms > 0) await this.sleep(ms);
  }
}

export type FetchOptions = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  pacer?: Pacer;
  /** Statuses returned to the caller as they are (e.g. 404 = "nothing found"). */
  allow?: number[];
  retries?: number;
  timeoutMs?: number;
  /** Clock time (ms) after which we stop waiting and throw RetryLater. */
  deadline?: number;
  /** A short name for error messages. Never the URL: it could carry a key. */
  label: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

export type HttpResult<T> = { status: number; data: T | null };

/** GET or POST JSON. Retries 429, 5xx and network errors, doubling the wait each time. */
export async function fetchJson<T>(url: string, o: FetchOptions): Promise<HttpResult<T>> {
  const sleep = o.sleep ?? realSleep;
  const now = o.now ?? Date.now;
  const doFetch = o.fetchImpl ?? fetch;
  const retries = o.retries ?? 4;
  let wait = 1000;
  for (let attempt = 0; ; attempt++) {
    if (o.pacer) {
      const delay = o.pacer.delay();
      if (delay > 0 && o.deadline && now() + delay > o.deadline)
        throw new RetryLater(`${o.label}: out of time`);
      await o.pacer.wait();
    }
    let status = 0;
    let retryAfterMs = 0;
    try {
      const res = await doFetch(url, {
        method: o.method ?? "GET",
        headers: o.headers,
        body: o.body,
        signal: AbortSignal.timeout(o.timeoutMs ?? 15_000),
      });
      status = res.status;
      if (res.ok) return { status, data: (await res.json()) as T };
      if (o.allow?.includes(status)) return { status, data: null };
      retryAfterMs = Number(res.headers.get("retry-after") ?? 0) * 1000 || 0;
      if (status !== 429 && status < 500) throw new HttpError(`${o.label}: HTTP ${status}`, status);
    } catch (e) {
      if (e instanceof HttpError) throw e;
      // network error or timeout: retry below
    }
    const pause = Math.max(wait, retryAfterMs);
    if (attempt >= retries || (o.deadline && now() + pause > o.deadline)) {
      if (status === 429) throw new RetryLater(`${o.label}: rate limit reached, waiting`);
      throw new Error(
        `${o.label}: ${status ? `HTTP ${status}` : "no answer"} after ${attempt + 1} tries`,
      );
    }
    await sleep(pause);
    wait *= 2;
  }
}

export class HttpError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

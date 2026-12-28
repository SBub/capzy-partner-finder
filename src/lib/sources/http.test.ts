import { describe, expect, it } from "vitest";
import { fetchJson, HttpError, Pacer, RetryLater } from "./http";

function clock() {
  let t = 0;
  const sleeps: number[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => void (sleeps.push(ms), (t += ms)),
    sleeps,
    advance: (ms: number) => (t += ms),
  };
}
const answers = (...list: (Response | Error)[]) => {
  let i = 0;
  const calls: number[] = [];
  const impl = (async () => {
    calls.push(i);
    const a = list[Math.min(i++, list.length - 1)];
    if (a instanceof Error) throw a;
    return a.clone();
  }) as unknown as typeof fetch;
  return { impl, calls };
};
const json = (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

describe("Pacer", () => {
  it("never lets more requests through than the limit allows", async () => {
    const c = clock();
    const pacer = new Pacer(500, c.now, c.sleep);
    for (let i = 0; i < 601; i++) await pacer.wait();
    // 601 requests need 600 gaps of 500 ms: the 601st starts no earlier than 5 minutes after the first.
    expect(c.now()).toBe(600 * 500);
  });
  it("does not wait when requests are already slow", async () => {
    const c = clock();
    const pacer = new Pacer(500, c.now, c.sleep);
    await pacer.wait();
    c.advance(2000);
    await pacer.wait();
    expect(c.sleeps).toEqual([]);
  });
  it("queues callers that arrive together", async () => {
    const c = clock();
    const pacer = new Pacer(500, c.now, c.sleep);
    await Promise.all([pacer.wait(), pacer.wait(), pacer.wait()]);
    expect(c.now()).toBe(1000); // started at 0, 500 and 1000 ms
  });
});

describe("fetchJson", () => {
  it("retries 429 and 5xx with a doubling wait, then succeeds", async () => {
    const c = clock();
    const f = answers(json(429), json(503), new Error("network"), json(200, { ok: true }));
    const res = await fetchJson<{ ok: boolean }>("https://source.test/x", {
      label: "test",
      fetchImpl: f.impl,
      sleep: c.sleep,
      now: c.now,
    });
    expect(res.data).toEqual({ ok: true });
    expect(c.sleeps).toEqual([1000, 2000, 4000]);
  });
  it("waits as long as Retry-After asks", async () => {
    const c = clock();
    const f = answers(json(429, {}, { "retry-after": "7" }), json(200, {}));
    await fetchJson("https://source.test/x", {
      label: "test",
      fetchImpl: f.impl,
      sleep: c.sleep,
      now: c.now,
    });
    expect(c.sleeps).toEqual([7000]);
  });
  it("a rate limit that does not clear is 'try later', not a failure", async () => {
    const c = clock();
    const f = answers(json(429));
    await expect(
      fetchJson("https://source.test/x", {
        label: "test",
        fetchImpl: f.impl,
        sleep: c.sleep,
        now: c.now,
        retries: 2,
      }),
    ).rejects.toBeInstanceOf(RetryLater);
    expect(f.calls.length).toBe(3);
  });
  it("stops waiting when the step is out of time", async () => {
    const c = clock();
    const f = answers(json(429));
    await expect(
      fetchJson("https://source.test/x", {
        label: "test",
        fetchImpl: f.impl,
        sleep: c.sleep,
        now: c.now,
        deadline: 500,
      }),
    ).rejects.toBeInstanceOf(RetryLater);
    expect(f.calls.length).toBe(1);
  });
  it("a server that keeps failing is an error", async () => {
    const c = clock();
    const f = answers(json(500));
    await expect(
      fetchJson("https://source.test/x", {
        label: "test",
        fetchImpl: f.impl,
        sleep: c.sleep,
        now: c.now,
        retries: 1,
      }),
    ).rejects.toThrow("test: HTTP 500 after 2 tries");
  });
  it("does not retry a wrong request, and can return 404 as 'nothing found'", async () => {
    const c = clock();
    const bad = answers(json(401));
    await expect(
      fetchJson("https://source.test/x", {
        label: "test",
        fetchImpl: bad.impl,
        sleep: c.sleep,
        now: c.now,
      }),
    ).rejects.toBeInstanceOf(HttpError);
    expect(bad.calls.length).toBe(1);
    const none = answers(json(404));
    expect(
      await fetchJson("https://source.test/x", {
        label: "test",
        fetchImpl: none.impl,
        allow: [404],
      }),
    ).toEqual({ status: 404, data: null });
  });
});

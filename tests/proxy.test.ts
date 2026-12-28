import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { newExpiry, SESSION_COOKIE, signSession, type Session } from "@/lib/auth/session";
import { proxy } from "@/proxy";

const SECRET = "test-secret-for-the-gate";
const ORIGIN = "http://localhost:3000";
const signedIn: Session = {
  name: "TEST Person",
  role: "salesperson",
  pid: "a1b2c3",
  exp: newExpiry(),
};
const passwordOnly: Session = { name: null, role: null, pid: null, exp: newExpiry() };

function request(
  path: string,
  options: { session?: Session; secret?: string; method?: string; cookie?: string } = {},
) {
  const cookie =
    options.cookie ??
    (options.session ? signSession(options.session, options.secret ?? SECRET) : undefined);
  return new NextRequest(`${ORIGIN}${path}`, {
    method: options.method ?? "GET",
    headers: cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {},
  });
}

/** What the gate did: let the request through, sent the browser elsewhere, or refused. */
function outcome(response: Response): string {
  const location = response.headers.get("location");
  if (location) return `redirect ${new URL(location).pathname}`;
  if (response.headers.get("x-middleware-next") === "1") return "through";
  return `refused ${response.status}`;
}

beforeEach(() => vi.stubEnv("SESSION_SECRET", SECRET));
afterEach(() => vi.unstubAllEnvs());

describe("the gate: nobody without the password", () => {
  it("sends a page request to the login page", () => {
    expect(outcome(proxy(request("/")))).toBe("redirect /login");
    expect(outcome(proxy(request("/firms/some-id")))).toBe("redirect /login");
    expect(outcome(proxy(request("/welcome")))).toBe("redirect /login");
  });

  it("lets the login page itself through", () => {
    expect(outcome(proxy(request("/login")))).toBe("through");
  });

  it("refuses an API request with 401 and a plain message", async () => {
    const response = proxy(request("/api/search/step", { method: "POST" }));
    expect(outcome(response)).toBe("refused 401");
    expect(await response.json()).toEqual({ error: "Please sign in again." });
  });

  it("treats a cookie signed with another secret, an expired one and a made-up one as no cookie", () => {
    expect(outcome(proxy(request("/", { session: signedIn, secret: "another-secret" })))).toBe(
      "redirect /login",
    );
    expect(outcome(proxy(request("/", { session: { ...signedIn, exp: 1 } })))).toBe(
      "redirect /login",
    );
    expect(outcome(proxy(request("/", { cookie: "made-up.cookie" })))).toBe("redirect /login");
  });

  it("lets nobody in when the secret is not set on the server", () => {
    vi.stubEnv("SESSION_SECRET", "");
    expect(outcome(proxy(request("/", { session: signedIn })))).toBe("redirect /login");
  });
});

describe("the gate: the transcript webhook and the job runner's address are the only open ones", () => {
  it("lets a POST to exactly that path through without a cookie", () => {
    expect(outcome(proxy(request("/api/webhooks/transcript", { method: "POST" })))).toBe("through");
  });

  it("keeps every other method and every nearby path closed", () => {
    expect(outcome(proxy(request("/api/webhooks/transcript", { method: "GET" })))).toBe(
      "refused 401",
    );
    expect(outcome(proxy(request("/api/webhooks/transcript/extra", { method: "POST" })))).toBe(
      "refused 401",
    );
    expect(outcome(proxy(request("/api/webhooks", { method: "POST" })))).toBe("refused 401");
    expect(outcome(proxy(request("/api/webhooks/other", { method: "POST" })))).toBe("refused 401");
  });

  it("lets the three methods of the job runner through on exactly its path", () => {
    for (const method of ["GET", "POST", "PUT"])
      expect(outcome(proxy(request("/api/inngest", { method }))), method).toBe("through");
  });

  it("keeps the job runner's other methods and every longer or nearby path closed", () => {
    for (const method of ["DELETE", "PATCH", "HEAD", "OPTIONS"])
      expect(outcome(proxy(request("/api/inngest", { method }))), method).toBe("refused 401");
    for (const path of ["/api/inngest/", "/api/inngest/extra", "/api/inngest2", "/api", "/inngest"])
      expect(outcome(proxy(request(path, { method: "POST" }))), path).not.toBe("through");
  });
});

describe("the gate: password typed, name not chosen yet", () => {
  it("sends every page to the welcome page and lets that page through", () => {
    expect(outcome(proxy(request("/", { session: passwordOnly })))).toBe("redirect /welcome");
    expect(outcome(proxy(request("/login", { session: passwordOnly })))).toBe("redirect /welcome");
    expect(outcome(proxy(request("/welcome", { session: passwordOnly })))).toBe("through");
  });

  it("refuses an API request with 401", async () => {
    const response = proxy(request("/api/search/step", { session: passwordOnly, method: "POST" }));
    expect(outcome(response)).toBe("refused 401");
    expect(await response.json()).toEqual({ error: "Please tell us your name first." });
  });

  it("counts a name without a role as not chosen", () => {
    const noRole = { ...signedIn, role: null };
    expect(outcome(proxy(request("/", { session: noRole })))).toBe("redirect /welcome");
  });
});

describe("the gate: signed in", () => {
  it("lets pages and API routes through", () => {
    expect(outcome(proxy(request("/", { session: signedIn })))).toBe("through");
    expect(outcome(proxy(request("/results", { session: signedIn })))).toBe("through");
    expect(outcome(proxy(request("/api/search/step", { session: signedIn, method: "POST" })))).toBe(
      "through",
    );
  });

  it("sends the login and welcome pages back to the list", () => {
    expect(outcome(proxy(request("/login", { session: signedIn })))).toBe("redirect /");
    expect(outcome(proxy(request("/welcome", { session: signedIn })))).toBe("redirect /");
  });
});

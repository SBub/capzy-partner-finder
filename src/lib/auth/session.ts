/**
 * The session cookie: a small JSON payload plus an HMAC-SHA256 signature.
 * Pure functions, no framework imports, so the proxy, the server code and the tests share them.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { PERSON_ID } from "./actor-name";

export const SESSION_COOKIE = "pf_session";
/** A random id for product analytics. It says nothing about who the person is. */
export const ANON_COOKIE = "pf_aid";
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

export const ROLES = ["salesperson", "sales_lead"] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_LABEL: Record<Role, string> = {
  salesperson: "Salesperson",
  sales_lead: "Sales lead",
};

export type Session = {
  /** The person's name as typed once. Null until they have typed it. */
  name: string | null;
  role: Role | null;
  /**
   * A random id given to this browser when the name is chosen. Two people who type the same name
   * get two ids, so the database can tell them apart. Null until the name is chosen.
   */
  pid: string | null;
  /** Expiry, in seconds since 1970. */
  exp: number;
};

function hmac(data: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(data).digest();
}

/** Compares two strings without leaking, through timing, where they differ. */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

export function signSession(session: Session, secret: string): string {
  if (!secret) throw new Error("SESSION_SECRET must be set");
  const body = Buffer.from(JSON.stringify(session), "utf8").toString("base64url");
  return `${body}.${hmac(body, secret).toString("base64url")}`;
}

/** Returns the session only when the signature is ours and it has not expired. */
export function verifySession(
  token: string | undefined | null,
  secret: string | undefined,
  nowMs = Date.now(),
): Session | null {
  if (!token || !secret) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, signature] = parts;
  const expected = hmac(body, secret);
  let given: Buffer;
  try {
    given = Buffer.from(signature, "base64url");
  } catch {
    return null;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  // The exact text must match too: base64url decoding ignores some trailing characters.
  if (given.toString("base64url") !== signature) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Partial<Session>;
    if (typeof parsed.exp !== "number" || parsed.exp * 1000 < nowMs) return null;
    const pid = typeof parsed.pid === "string" && PERSON_ID.test(parsed.pid) ? parsed.pid : null;
    // A name without a person id (a cookie from before ids existed) counts as "name not chosen yet":
    // the person is asked once more and gets an id.
    const name = pid && typeof parsed.name === "string" && parsed.name.trim() ? parsed.name : null;
    const role = name && ROLES.includes(parsed.role as Role) ? (parsed.role as Role) : null;
    return { name, role, pid, exp: parsed.exp };
  } catch {
    return null;
  }
}

export function newExpiry(nowMs = Date.now()): number {
  return Math.floor(nowMs / 1000) + SESSION_MAX_AGE_SECONDS;
}

export { PERSON_ID, actorKey, displayActor } from "./actor-name";

export function newPersonId(): string {
  return randomBytes(3).toString("hex");
}

/**
 * A short keyed hash of a network address, for counting wrong passwords. The address itself is
 * never stored, and without the secret the hash cannot be turned back into it.
 */
export function addressHash(address: string, secret: string): string {
  return createHmac("sha256", secret).update(`login-address:${address}`).digest("hex").slice(0, 32);
}

/**
 * The login limit. Settings, read from the environment.
 *   LOGIN_MAX_WRONG_PASSWORDS      tries one address gets inside its window (10); 0 switches the limit off
 *   LOGIN_WINDOW_MINUTES           that window (15)
 *   LOGIN_GLOBAL_MAX_WRONG         tries all addresses together get inside the global window
 *                                  (twice the per-address number: 20). The backstop against a guesser
 *                                  who changes address on every try.
 *   LOGIN_GLOBAL_WINDOW_MINUTES    the global window (5). Short on purpose: when it is reached,
 *                                  everyone waits at most this long.
 *   LOGIN_ADDRESS_HEADER           the header the hosting platform writes the client address into
 *                                  ("x-vercel-forwarded-for")
 * One person alone cannot reach the global number: their own address stops them first.
 */
export function loginLimit(env: Record<string, string | undefined> = process.env): {
  maxWrong: number;
  windowMinutes: number;
  globalMaxWrong: number;
  globalWindowMinutes: number;
  addressHeader: string;
} {
  const number = (value: string | undefined, fallback: number) => {
    const n = Number(value);
    return value !== undefined && value.trim() !== "" && Number.isInteger(n) && n >= 0
      ? n
      : fallback;
  };
  const maxWrong = number(env.LOGIN_MAX_WRONG_PASSWORDS, 10);
  const header = (env.LOGIN_ADDRESS_HEADER ?? "").trim().toLowerCase();
  return {
    maxWrong,
    windowMinutes: Math.max(1, number(env.LOGIN_WINDOW_MINUTES, 15)),
    globalMaxWrong: Math.max(1, number(env.LOGIN_GLOBAL_MAX_WRONG, Math.max(2, maxWrong * 2))),
    globalWindowMinutes: Math.max(1, number(env.LOGIN_GLOBAL_WINDOW_MINUTES, 5)),
    addressHeader: /^[a-z0-9-]+$/.test(header) ? header : "x-vercel-forwarded-for",
  };
}

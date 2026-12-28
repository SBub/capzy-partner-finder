import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { randomUUID } from "node:crypto";
import {
  ANON_COOKIE,
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  actorKey,
  newExpiry,
  newPersonId,
  signSession,
  verifySession,
  type Role,
  type Session,
} from "./session";

/**
 * The signed-in person.
 *   name         the ACTOR TEXT that is saved with everything this person does and compared to decide
 *                "is this my call?": the typed name plus the person id, for example "Alex #3fa9c1".
 *                Two people who typed the same name have different actor texts.
 *   displayName  the name as typed. This is what a screen shows; for an actor text read back from
 *                the database use displayActor() from actor-name.ts.
 */
export type Actor = { name: string; displayName: string; role: Role };

/** Remembers the person id of this browser, so the same person keeps their id after signing out and in again. */
const PERSON_COOKIE = "pf_person";
const PERSON_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

function toActor(session: Session | null): Actor | null {
  if (!session?.name || !session.role || !session.pid) return null;
  return {
    name: actorKey(session.name, session.pid),
    displayName: session.name,
    role: session.role,
  };
}

export async function getSession(): Promise<Session | null> {
  // A session is checked against the current time, so this always runs at request time, never ahead of it.
  await connection();
  const store = await cookies();
  return verifySession(store.get(SESSION_COOKIE)?.value, process.env.SESSION_SECRET);
}

/** For pages: the signed-in person, or a redirect to the right step. */
export async function requireActor(): Promise<Actor> {
  const session = await getSession();
  if (!session) redirect("/login");
  const actor = toActor(session);
  if (!actor) redirect("/welcome");
  return actor;
}

/** For route handlers: the signed-in person or null (the handler answers 401). */
export async function actorOrNull(): Promise<Actor | null> {
  return toActor(await getSession());
}

const cookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: SESSION_MAX_AGE_SECONDS,
};

export async function writeSession(name: string | null, role: Role | null): Promise<void> {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET must be set");
  const store = await cookies();
  // The person id is made when the name is chosen. The same browser choosing the same name again
  // keeps its id (so call-backs stay theirs); another name, or another browser, gets a new one.
  let pid: string | null = null;
  if (name) {
    const known = verifySession(store.get(PERSON_COOKIE)?.value, secret);
    pid =
      known?.pid && known.name?.toLowerCase() === name.toLowerCase() ? known.pid : newPersonId();
    const remember: Session = {
      name,
      role: null,
      pid,
      exp: Math.floor(Date.now() / 1000) + PERSON_MAX_AGE_SECONDS,
    };
    store.set(PERSON_COOKIE, signSession(remember, secret), {
      ...cookieOptions,
      maxAge: PERSON_MAX_AGE_SECONDS,
    });
  }
  store.set(
    SESSION_COOKIE,
    signSession({ name, role, pid, exp: newExpiry() }, secret),
    cookieOptions,
  );
  // Analytics id: random, not tied to the name. Readable by the page so both sides use the same id.
  if (!store.get(ANON_COOKIE)?.value) {
    store.set(ANON_COOKIE, randomUUID(), { ...cookieOptions, httpOnly: false });
  }
}

export async function clearSession(): Promise<void> {
  const store = await cookies();
  store.delete(SESSION_COOKIE);
}

export async function anonymousId(): Promise<string | null> {
  const store = await cookies();
  const value = store.get(ANON_COOKIE)?.value;
  return value && /^[0-9a-f-]{36}$/i.test(value) ? value : null;
}

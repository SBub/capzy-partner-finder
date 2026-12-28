import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ANON_COOKIE,
  SESSION_COOKIE,
  newExpiry,
  signSession,
  verifySession,
} from "@/lib/auth/session";

/**
 * The server side of signing in, with the browser's cookies replaced by a plain map.
 * Everything else is the real code: the cookies written here are read back with the real signature check.
 */
const jar = new Map<string, { value: string; options?: Record<string, unknown> }>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)!.value } : undefined),
    set: (name: string, value: string, options?: Record<string, unknown>) =>
      void jar.set(name, { value, options }),
    delete: (name: string) => void jar.delete(name),
  }),
}));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

const SECRET = "test-secret-for-the-auth-server";
const { actorOrNull, anonymousId, clearSession, getSession, requireActor, writeSession } =
  await import("@/lib/auth/server");

beforeEach(() => {
  jar.clear();
  vi.stubEnv("SESSION_SECRET", SECRET);
});

describe("who is signed in", () => {
  it("sends a visitor with no session to the login page", async () => {
    await expect(requireActor()).rejects.toThrow("redirect:/login");
    expect(await actorOrNull()).toBeNull();
  });

  it("sends a visitor with a forged session to the login page", async () => {
    jar.set(SESSION_COOKIE, {
      value: signSession(
        { name: "TEST Person", role: "sales_lead", pid: "a1b2c3", exp: newExpiry() },
        "another-secret",
      ),
    });
    await expect(requireActor()).rejects.toThrow("redirect:/login");
    expect(await actorOrNull()).toBeNull();
  });

  it("sends someone who gave the password but no name yet to the welcome page", async () => {
    await writeSession(null, null);
    expect(await getSession()).toMatchObject({ name: null, role: null, pid: null });
    await expect(requireActor()).rejects.toThrow("redirect:/welcome");
    expect(await actorOrNull()).toBeNull();
  });

  it("knows the person by name plus person id, and shows the name alone", async () => {
    await writeSession("TEST Person", "sales_lead");
    const actor = await requireActor();
    expect(actor.displayName).toBe("TEST Person");
    expect(actor.role).toBe("sales_lead");
    expect(actor.name).toMatch(/^TEST Person #[0-9a-f]{6}$/);
    expect(await actorOrNull()).toEqual(actor);
  });

  it("lets nobody in when the server has no secret, and refuses to write a session", async () => {
    await writeSession("TEST Person", "salesperson");
    vi.stubEnv("SESSION_SECRET", "");
    expect(await getSession()).toBeNull();
    await expect(writeSession("TEST Person", "salesperson")).rejects.toThrow("SESSION_SECRET");
  });

  it("signs out by removing the session, after which pages ask for the password again", async () => {
    await writeSession("TEST Person", "salesperson");
    await clearSession();
    await expect(requireActor()).rejects.toThrow("redirect:/login");
  });
});

describe("the person id of a browser", () => {
  const actorName = async () => (await requireActor()).name;

  it("stays the same when the same person signs out and in again, also with the name in another case", async () => {
    await writeSession("TEST Person", "salesperson");
    const first = await actorName();
    await clearSession();
    await writeSession(null, null);
    await writeSession("test person", "sales_lead");
    expect((await actorName()).split("#")[1]).toBe(first.split("#")[1]);
  });

  it("is a new one when another name is typed in the same browser", async () => {
    await writeSession("TEST Person", "salesperson");
    const first = await actorName();
    await writeSession("TEST Colleague", "salesperson");
    const second = await actorName();
    expect(second.startsWith("TEST Colleague #")).toBe(true);
    expect(second.split("#")[1]).not.toBe(first.split("#")[1]);
  });

  it("is a new one in another browser, so two people with one name are two actors", async () => {
    await writeSession("TEST Person", "salesperson");
    const first = await actorName();
    jar.clear();
    await writeSession("TEST Person", "salesperson");
    expect(await actorName()).not.toBe(first);
  });

  it("is not taken from a remembered cookie that was not signed by us", async () => {
    jar.set("pf_person", {
      value: signSession(
        { name: "TEST Person", role: null, pid: "abcdef", exp: newExpiry() },
        "another-secret",
      ),
    });
    await writeSession("TEST Person", "salesperson");
    expect(await actorName()).not.toBe("TEST Person #abcdef");
  });
});

describe("the cookies that are written", () => {
  it("keeps the session cookie away from scripts and gives it the session's lifetime", async () => {
    await writeSession("TEST Person", "salesperson");
    const cookie = jar.get(SESSION_COOKIE)!;
    expect(cookie.options).toMatchObject({
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 7 * 24 * 60 * 60,
    });
    expect(verifySession(cookie.value, SECRET)?.name).toBe("TEST Person");
  });

  it("gives analytics a random id that says nothing about the person, and keeps it across sign-ins", async () => {
    expect(await anonymousId()).toBeNull();
    await writeSession("TEST Person", "salesperson");
    const id = await anonymousId();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(id).not.toContain("TEST");
    expect(jar.get(ANON_COOKIE)!.options).toMatchObject({ httpOnly: false });
    await writeSession("TEST Colleague", "sales_lead");
    expect(await anonymousId()).toBe(id);
  });

  it("does not hand analytics a cookie value that is not an id", async () => {
    jar.set(ANON_COOKIE, { value: "TEST Person <script>" });
    expect(await anonymousId()).toBeNull();
  });
});

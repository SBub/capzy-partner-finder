import { beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE, verifySession } from "@/lib/auth/session";

/**
 * Signing in, with the three outside edges replaced: the browser's cookies (a map), the request's address
 * (variables, one per header) and the two database functions that count password tries (a counter in
 * memory that follows the same rule as login_try and login_succeeded in the database).
 * The password check, the limit and the session written are the real code.
 */
const jar = new Map<string, string>();
let address: string | null = "192.0.2.10";
let platformAddress: string | null = null;
let realIp: string | null = null;
const wrongTries = new Map<string, number>();
let counterBroken = false;

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
  headers: async () => ({
    get: (name: string) =>
      name === "x-forwarded-for"
        ? address
        : name === (process.env.LOGIN_ADDRESS_HEADER ?? "x-vercel-forwarded-for")
          ? platformAddress
          : name === "x-real-ip"
            ? realIp
            : null,
  }),
}));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("@/lib/db", () => ({
  db: () => ({
    rpc: async (name: string, args: { p_ip_hash: string; p_max: number; p_global_max: number }) => {
      if (counterBroken) throw new Error("database down");
      if (name === "login_succeeded") {
        wrongTries.delete(args.p_ip_hash);
        return { data: null, error: null };
      }
      if (name !== "login_try") throw new Error(`unexpected function ${name}`);
      const mine = wrongTries.get(args.p_ip_hash) ?? 0;
      const all = [...wrongTries.values()].reduce((sum, n) => sum + n, 0);
      if (mine >= args.p_max)
        return { data: { allowed: false, reason: "address", tries: mine }, error: null };
      if (all >= args.p_global_max)
        return { data: { allowed: false, reason: "everyone", tries: mine }, error: null };
      wrongTries.set(args.p_ip_hash, mine + 1);
      return { data: { allowed: true, reason: null, tries: mine + 1 }, error: null };
    },
  }),
}));

const SECRET = "test-secret-for-the-login";
const PASSWORD = "made-up-password";
const { loginAction, signOutAction, welcomeAction } = await import("@/lib/actions/auth");

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};
const login = (password: string) => loginAction({}, form({ password }));
const session = () => verifySession(jar.get(SESSION_COOKIE), SECRET);

beforeEach(() => {
  jar.clear();
  wrongTries.clear();
  counterBroken = false;
  address = "192.0.2.10";
  platformAddress = null;
  realIp = null;
  vi.unstubAllEnvs();
  vi.stubEnv("SESSION_SECRET", SECRET);
  vi.stubEnv("APP_PASSWORD", PASSWORD);
  vi.stubEnv("LOGIN_MAX_WRONG_PASSWORDS", "3");
  vi.stubEnv("LOGIN_WINDOW_MINUTES", "15");
  vi.stubEnv("LOGIN_GLOBAL_MAX_WRONG", "50");
});

describe("the password gate", () => {
  it("lets the right password in: a session with no name yet, then the welcome page", async () => {
    await expect(login(PASSWORD)).rejects.toThrow("redirect:/welcome");
    expect(session()).toMatchObject({ name: null, role: null });
  });

  it("refuses a wrong, a near and an empty password, and writes no session", async () => {
    vi.stubEnv("LOGIN_MAX_WRONG_PASSWORDS", "10");
    for (const wrong of ["something-else", `${PASSWORD} `, PASSWORD.slice(0, -1), ""]) {
      expect(await login(wrong), wrong).toEqual({ error: "That password is not right." });
    }
    expect(session()).toBeNull();
  });

  it("says so when the server has no password or no secret, instead of letting anyone in", async () => {
    vi.stubEnv("APP_PASSWORD", "");
    expect((await login("")).error).toContain("not set up yet");
    vi.stubEnv("APP_PASSWORD", PASSWORD);
    vi.stubEnv("SESSION_SECRET", "");
    expect((await login(PASSWORD)).error).toContain("not set up yet");
  });
});

describe("the limit on wrong passwords", () => {
  it("says on the last allowed wrong try that the address must now wait", async () => {
    await login("wrong-1");
    await login("wrong-2");
    expect((await login("wrong-3")).error).toBe(
      "That password is not right. Too many wrong passwords from this address. Please wait 15 minutes and try again.",
    );
  });

  it("then refuses even the right password from that address", async () => {
    for (const wrong of ["wrong-1", "wrong-2", "wrong-3"]) await login(wrong);
    expect((await login(PASSWORD)).error).toBe(
      "Too many wrong passwords from this address. Please wait 15 minutes and try again.",
    );
    expect(session()).toBeNull();
  });

  it("counts each address by itself", async () => {
    for (const wrong of ["wrong-1", "wrong-2", "wrong-3"]) await login(wrong);
    address = "192.0.2.77";
    await expect(login(PASSWORD)).rejects.toThrow("redirect:/welcome");
  });

  it("takes the first address of a forwarded chain, so a proxy in between does not merge people", async () => {
    address = "192.0.2.10, 198.51.100.1";
    for (const wrong of ["wrong-1", "wrong-2", "wrong-3"]) await login(wrong);
    address = "192.0.2.10, 198.51.100.200";
    expect((await login(PASSWORD)).error).toContain("Too many wrong passwords");
    address = "192.0.2.11, 198.51.100.1";
    await expect(login(PASSWORD)).rejects.toThrow("redirect:/welcome");
  });

  it("forgets the tries of an address after a right password: they were not wrong guesses", async () => {
    await login("wrong-1");
    await login("wrong-2");
    await expect(login(PASSWORD)).rejects.toThrow("redirect:/welcome");
    expect(wrongTries.size).toBe(0);
    jar.clear();
    await login("wrong-1");
    expect(await login("wrong-2")).toEqual({ error: "That password is not right." });
  });

  it("reads the address from the header the hosting platform writes, not from one the sender can write", async () => {
    platformAddress = "203.0.113.5";
    for (const made of ["192.0.2.1", "192.0.2.2", "192.0.2.3"]) {
      address = made;
      await login("wrong");
    }
    address = "192.0.2.4";
    expect((await login(PASSWORD)).error).toContain("Too many wrong passwords from this address");
    platformAddress = "203.0.113.6";
    await expect(login(PASSWORD)).rejects.toThrow("redirect:/welcome");
  });

  it("falls back to x-real-ip, and to the forwarded chain only when neither exists", async () => {
    realIp = "203.0.113.9";
    for (const made of ["192.0.2.1", "192.0.2.2", "192.0.2.3"]) {
      address = made;
      await login("wrong");
    }
    expect((await login(PASSWORD)).error).toContain("Too many wrong passwords from this address");
  });

  it("takes the platform header's name from the setting", async () => {
    vi.stubEnv("LOGIN_ADDRESS_HEADER", "x-made-up-platform-address");
    platformAddress = "203.0.113.5";
    for (const made of ["192.0.2.1", "192.0.2.2", "192.0.2.3"]) {
      address = made;
      await login("wrong");
    }
    address = "192.0.2.4";
    expect((await login(PASSWORD)).error).toContain("Too many wrong passwords from this address");
  });

  it("stops a guesser who changes address on every try, for everyone, for the short window only", async () => {
    vi.stubEnv("LOGIN_GLOBAL_MAX_WRONG", "5");
    vi.stubEnv("LOGIN_GLOBAL_WINDOW_MINUTES", "2");
    for (let i = 1; i <= 5; i += 1) {
      platformAddress = `203.0.113.${i}`;
      expect(await login("wrong")).toEqual({ error: "That password is not right." });
    }
    platformAddress = "203.0.113.200";
    expect(await login(PASSWORD)).toEqual({
      error: "Too many wrong passwords right now. Please wait 2 minutes and try again.",
    });
    expect(session()).toBeNull();
  });

  it("never locks the owner out when the count cannot be read", async () => {
    counterBroken = true;
    expect(await login("wrong")).toEqual({ error: "That password is not right." });
    await expect(login(PASSWORD)).rejects.toThrow("redirect:/welcome");
  });

  it("is off with 0 tries: nothing is counted and nobody is made to wait", async () => {
    vi.stubEnv("LOGIN_MAX_WRONG_PASSWORDS", "0");
    for (let i = 0; i < 6; i += 1)
      expect(await login(`wrong-${i}`)).toEqual({ error: "That password is not right." });
    expect(wrongTries.size).toBe(0);
    await expect(login(PASSWORD)).rejects.toThrow("redirect:/welcome");
  });
});

describe("choosing a name and a role", () => {
  const welcome = (fields: Record<string, string>) => welcomeAction({}, form(fields));
  const signedIn = async () => {
    await expect(login(PASSWORD)).rejects.toThrow("redirect:/welcome");
  };

  it("sends someone without a session back to the login page", async () => {
    await expect(welcome({ name: "TEST Person", role: "salesperson" })).rejects.toThrow(
      "redirect:/login",
    );
  });

  it("saves the name with tidy spaces and the role, then opens the list", async () => {
    await signedIn();
    await expect(welcome({ name: "  TEST   Person ", role: "sales_lead" })).rejects.toThrow(
      "redirect:/",
    );
    expect(session()).toMatchObject({ name: "TEST Person", role: "sales_lead" });
    expect(session()?.pid).toMatch(/^[0-9a-f]{6}$/);
  });

  it("asks again for a name shorter than 2 or longer than 40 characters", async () => {
    await signedIn();
    for (const name of ["", " T ", "T".repeat(41)]) {
      expect(await welcome({ name, role: "salesperson" }), name).toEqual({
        error: "Please type your name (2 to 40 characters).",
      });
    }
    expect(session()?.name).toBeNull();
    await expect(welcome({ name: "T".repeat(40), role: "salesperson" })).rejects.toThrow(
      "redirect:/",
    );
  });

  it("accepts only the two roles there are", async () => {
    await signedIn();
    for (const role of ["", "admin", "Sales lead"]) {
      expect(await welcome({ name: "TEST Person", role }), role).toEqual({
        error: "Please choose Salesperson or Sales lead.",
      });
    }
    expect(session()?.role).toBeNull();
  });

  it("signs out: the session is gone and the login page opens", async () => {
    await signedIn();
    await expect(signOutAction()).rejects.toThrow("redirect:/login");
    expect(session()).toBeNull();
  });
});

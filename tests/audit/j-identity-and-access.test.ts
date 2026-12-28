/**
 * J. Never let someone without the password read or write anything, and never save a write without
 * the name of who did it.
 *
 * Enforced in application code: the proxy (src/proxy.ts) checks a signed cookie on every address; each
 * server action checks it again (requireActor). Enforced in the database: the actor columns are
 * NOT NULL and the functions refuse an empty name.
 * This row is not a database matter for the most part. The closest honest automated tests are: the
 * proxy function called for every route found in src/app, the cookie functions called with forged
 * cookies, and a source scan of the server actions. They do not start a browser or the server.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import {
  actorKey,
  addressHash,
  displayActor,
  loginLimit,
  newExpiry,
  newPersonId,
  signSession,
  verifySession,
  SESSION_COOKIE,
} from "@/lib/auth/session";
import { config, proxy } from "@/proxy";
import { APP_ROOT, HAS_PSQL, inRolledBackSession, makeWorld, tagged, type World } from "./helpers";

const SECRET = "zzaudit-made-up-secret-for-tests-only";
let savedSecret: string | undefined;
beforeAll(() => {
  savedSecret = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = SECRET;
});
afterAll(() => {
  if (savedSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = savedSecret;
});

/** Every address the app serves, read from the folders of src/app. */
function routes(dir = path.join(APP_ROOT, "src/app"), url = ""): { url: string; api: boolean }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) {
      const part = /^\(.*\)$/.test(e.name)
        ? ""
        : `/${e.name.replace(/^\[.*\]$/, "00000000-0000-4000-8000-000000000000")}`;
      return routes(path.join(dir, e.name), url + part);
    }
    if (e.name === "page.tsx") return [{ url: url || "/", api: false }];
    if (e.name === "route.ts") return [{ url, api: true }];
    return [];
  });
}
const ask = (url: string, o: { cookie?: string; method?: string } = {}) =>
  proxy(
    new NextRequest(`http://localhost:3000${url}`, {
      method: o.method ?? "GET",
      headers: o.cookie ? { cookie: `${SESSION_COOKIE}=${o.cookie}` } : {},
    }),
  );
const passes = (res: Response) => res.headers.get("x-middleware-next") === "1";

describe("J. no page and no API address opens without the password", () => {
  const all = routes();
  // Open by design, each behind a signature of its own; not part of this review.
  const OPEN = [
    "POST /api/webhooks/transcript",
    "GET /api/inngest",
    "POST /api/inngest",
    "PUT /api/inngest",
  ];

  it("the route list was found", () => {
    expect(all.map((r) => r.url)).toEqual(
      expect.arrayContaining([
        "/",
        "/login",
        "/welcome",
        "/firms/00000000-0000-4000-8000-000000000000",
        "/api/search/step",
      ]),
    );
  });

  it("the gate runs on every address except static files", () => {
    expect(config.matcher).toEqual(["/((?!_next/static|_next/image|favicon.ico).*)"]);
  });

  it.each(all.filter((r) => r.url !== "/login"))(
    "$url without a cookie is refused",
    ({ url, api }) => {
      for (const method of ["GET", "POST"]) {
        if (OPEN.includes(`${method} ${url}`)) continue;
        const res = ask(url, { method });
        expect(passes(res)).toBe(false);
        if (api) expect(res.status).toBe(401);
        else expect(res.headers.get("location")).toBe("http://localhost:3000/login");
      }
    },
  );

  it("exactly two addresses are open without the password: the webhook for POST, and the job runner's", () => {
    const open = all.flatMap((r) =>
      ["GET", "POST", "PUT", "DELETE"]
        .filter((method) => r.url !== "/login" && passes(ask(r.url, { method })))
        .map((method) => `${method} ${r.url}`),
    );
    expect(open.sort()).toEqual([...OPEN].sort());
  });

  it("with the password but without a name, only the page that asks for the name opens", () => {
    const cookie = signSession({ name: null, role: null, pid: null, exp: newExpiry() }, SECRET);
    expect(passes(ask("/welcome", { cookie }))).toBe(true);
    expect(ask("/", { cookie }).headers.get("location")).toBe("http://localhost:3000/welcome");
    expect(ask("/api/search/step", { cookie, method: "POST" }).status).toBe(401);
  });

  it("with password and name the pages open", () => {
    const cookie = signSession(
      { name: "ZZAUDIT Person A", role: "salesperson", pid: "a1b2c3", exp: newExpiry() },
      SECRET,
    );
    expect(passes(ask("/", { cookie }))).toBe(true);
    expect(passes(ask("/api/search/step", { cookie, method: "POST" }))).toBe(true);
  });
});

describe("J. the cookie cannot be forged", () => {
  const good = signSession(
    { name: "ZZAUDIT Person A", role: "salesperson", pid: "a1b2c3", exp: newExpiry() },
    SECRET,
  );
  const [body, signature] = good.split(".");
  const encode = (o: unknown) => Buffer.from(JSON.stringify(o), "utf8").toString("base64url");

  it("a real cookie is accepted", () => {
    expect(verifySession(good, SECRET)).toMatchObject({
      name: "ZZAUDIT Person A",
      role: "salesperson",
    });
  });
  it("another name or role with the old signature is refused", () => {
    expect(
      verifySession(
        `${encode({ name: "ZZAUDIT Someone Else", role: "sales_lead", pid: "a1b2c3", exp: newExpiry() })}.${signature}`,
        SECRET,
      ),
    ).toBeNull();
    expect(
      passes(
        ask("/", {
          cookie: `${encode({ name: "ZZAUDIT Someone Else", role: "sales_lead", pid: "a1b2c3", exp: newExpiry() })}.${signature}`,
        }),
      ),
    ).toBe(false);
  });
  it("no signature, an empty signature, a signature made with another secret, and extra characters are refused", () => {
    expect(verifySession(body, SECRET)).toBeNull();
    expect(verifySession(`${body}.`, SECRET)).toBeNull();
    expect(
      verifySession(
        signSession(
          { name: "ZZAUDIT Person A", role: "salesperson", pid: "a1b2c3", exp: newExpiry() },
          "another-secret",
        ),
        SECRET,
      ),
    ).toBeNull();
    expect(verifySession(`${good}A`, SECRET)).toBeNull();
    expect(verifySession(`${good}.x`, SECRET)).toBeNull();
  });
  it("an expired cookie and a missing secret are refused, and a made-up role is not kept", () => {
    expect(
      verifySession(
        signSession(
          {
            name: "ZZAUDIT Person A",
            role: "salesperson",
            pid: "a1b2c3",
            exp: Math.floor(Date.now() / 1000) - 10,
          },
          SECRET,
        ),
        SECRET,
      ),
    ).toBeNull();
    expect(verifySession(good, "")).toBeNull();
    expect(verifySession(good, undefined)).toBeNull();
    expect(
      verifySession(
        signSession(
          { name: "ZZAUDIT Person A", role: "owner" as never, pid: "a1b2c3", exp: newExpiry() },
          SECRET,
        ),
        SECRET,
      )?.role,
    ).toBeNull();
  });
});

const actionsDir = path.join(APP_ROOT, "src/lib/actions");
const actionFiles = () =>
  readdirSync(actionsDir).filter(
    (f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "learning.ts",
  ); // learning.ts is outside this review

describe("J. every write knows who did it", () => {
  it("every server action that a signed-in page can call checks the session itself", () => {
    const unchecked: string[] = [];
    for (const file of actionFiles()) {
      const source = readFileSync(path.join(actionsDir, file), "utf8");
      if (!/^\s*"use server"/m.test(source)) continue;
      for (const part of source.split(/^export async function /m).slice(1)) {
        const name = part.slice(0, part.indexOf("("));
        if (["loginAction", "welcomeAction", "signOutAction"].includes(name)) continue; // these make or end the session
        if (!/requireActor\(|actorOrNull\(/.test(part)) unchecked.push(`${file}: ${name}`);
      }
    }
    expect(unchecked).toEqual([]);
  });

  it.skipIf(!HAS_PSQL)(
    "the database has a 'who' column that cannot be empty on every record of something a person did",
    () => {
      const out = inRolledBackSession(
        `
      select 'WHO ' || table_name || '.' || column_name || ' ' || is_nullable from information_schema.columns
       where table_schema = 'public' and (table_name, column_name) in (('sales_call','actor'), ('status_change','actor'), ('firm_group','created_by'), ('do_not_contact','set_by'))
       order by 1;`,
        "postgres",
      );
      expect(tagged(out, "WHO")).toEqual([
        "do_not_contact.set_by NO",
        "firm_group.created_by NO",
        "sales_call.actor NO",
        "status_change.actor NO",
      ]);
    },
  );

  /**
   * WEAK: search_run.started_by may be empty. The app always fills it (startSearch passes the name),
   * but the database would accept a search with nobody's name on it.
   * Fix (SQL): `alter table search_run alter column started_by set not null` (after filling old rows).
   */
  test.skipIf(!HAS_PSQL)("a search cannot be saved without the name of who started it", () => {
    const out = inRolledBackSession(
      "select 'WHO ' || is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'search_run' and column_name = 'started_by';",
      "postgres",
    );
    expect(tagged(out, "WHO")).toEqual(["NO"]);
  });

  let world: World;
  beforeAll(async () => {
    world = await makeWorld();
  });
  afterAll(() => world.cleanup());

  it("a call or a list without a name is refused by the database", async () => {
    const firm = await world.firm({ label: "Who" });
    expect((await world.startCall(firm.id, "   ")).error?.message).toContain("actor_required");
    const { db } = await import("@/lib/db");
    const res = await db().rpc("create_group", {
      p_city_key: `${world.cityKey}-who`,
      p_seq: 1,
      p_rules_version: 1,
      p_actor: "",
      p_note: null,
      p_members: [],
    });
    expect(res.error?.message).toContain("actor_required");
  });
});

describe("J. what was weak, now closed", () => {
  /**
   * WAS WEAK: the name is whatever a person types on the welcome page, and two people who both typed
   * "Alex" were one person to the database: each could take over the other's reserved firm and save
   * the other's result.
   * NOW: when the name is chosen, the signed cookie also gets a random person id, and the actor text
   * saved with every reservation and result is "name #id". Same name, two browsers: two actors.
   * (A person can still sign out and type a colleague's name; they get their own id, not the
   * colleague's. Names are still not accounts.)
   */
  test("two people who type the same name are two different actors", () => {
    const [one, two] = [newPersonId(), newPersonId()];
    expect(one).toMatch(/^[0-9a-f]{6}$/);
    expect(one).not.toBe(two);
    expect(actorKey("Alex", one)).not.toBe(actorKey("Alex", two));
    // The screen shows the name only.
    expect(displayActor(actorKey("Alex", one))).toBe("Alex");
    expect(displayActor("ZZAUDIT Person A")).toBe("ZZAUDIT Person A");
    expect(displayActor(null)).toBe("");
  });

  test("the person id travels in the signed cookie, and a cookie without one has no name yet", () => {
    const withId = verifySession(
      signSession({ name: "Alex", role: "salesperson", pid: "0f1e2d", exp: newExpiry() }, SECRET),
      SECRET,
    );
    expect(withId).toMatchObject({ name: "Alex", pid: "0f1e2d" });
    // A cookie from before ids existed, or one with a made-up id: the person is asked for the name again.
    for (const pid of [null, "", "not-an-id", "0F1E2D3C4B"]) {
      const old = verifySession(
        signSession(
          { name: "Alex", role: "salesperson", pid: pid as string | null, exp: newExpiry() },
          SECRET,
        ),
        SECRET,
      );
      expect(old).toMatchObject({ name: null, role: null, pid: null });
    }
  });

  test("the welcome step and the actor use the person id (source scan)", () => {
    const server = readFileSync(path.join(APP_ROOT, "src/lib/auth/server.ts"), "utf8");
    expect(server).toContain("newPersonId()");
    expect(server).toContain("actorKey(session.name, session.pid)");
  });

  it("with the same name under two ids, the second person cannot take the first one's firm or save their result", async () => {
    const world = await makeWorld();
    try {
      const firm = await world.firm({ label: "Same Name" });
      const alexOne = actorKey("ZZAUDIT Alex", "aaaaaa");
      const alexTwo = actorKey("ZZAUDIT Alex", "bbbbbb");
      const call = await world.startCall(firm.id, alexOne);
      expect(call.error).toBeNull();
      expect((await world.startCall(firm.id, alexTwo)).error?.message).toContain("firm_taken");
      expect(
        (await world.saveResult(call.data as string, alexTwo, "joined")).error?.message,
      ).toContain("not_your_call");
    } finally {
      await world.cleanup();
    }
  });

  /**
   * WAS WEAK: "Sales lead" is a box anyone can tick on the welcome page, and no task-1 action looked
   * at it. NOW: pickFirstGroupAction and every lead-only action of the learning step check the role on
   * the server before doing anything. It stays an honour system until names are real accounts.
   * Still open, outside src/lib/actions: the search step route also makes the first list when a
   * search finishes, for whoever is signed in.
   */
  test("the action that makes the first list checks that the person is the sales lead", () => {
    const source = readFileSync(path.join(actionsDir, "search.ts"), "utf8");
    const pick = source.slice(source.indexOf("export async function pickFirstGroupAction"));
    expect(pick).toMatch(/actor\.role !== "sales_lead"/);
    expect(pick.indexOf('actor.role !== "sales_lead"')).toBeLessThan(
      pick.indexOf("ensureFirstGroup("),
    );
  });

  test("every lead-only action of the learning step checks the role on the server first", () => {
    const source = readFileSync(path.join(actionsDir, "learning.ts"), "utf8");
    for (const name of [
      "simulateGroupStepAction",
      "resetSimulationAction",
      "approveProposalAction",
      "withdrawApprovalAction",
      "promoteApprovedAction",
      "rejectProposalAction",
    ]) {
      const body = source
        .slice(source.indexOf(`export async function ${name}`))
        .split("\nexport async function ")[0];
      const check = body.indexOf("if (!isSalesLead(actor)) return");
      expect(check, name).toBeGreaterThan(0);
      for (const work of [
        "simulateGroup(",
        "resetSimulation(",
        "approveProposal(",
        "withdrawApproval(",
        "promoteApproved(",
        "rejectProposal(",
      ]) {
        const at = body.search(new RegExp(`(await|return) ${work.replace("(", "\\(")}`));
        if (at >= 0) expect(check, name).toBeLessThan(at);
      }
    }
  });

  /**
   * WAS WEAK: one shared password and no limit on tries.
   * NOW: wrong passwords are counted per address (a keyed hash, never the address) in the database;
   * at the limit the login answers "Too many wrong passwords" without looking at the password.
   * The numbers are settings: LOGIN_MAX_WRONG_PASSWORDS (10) and LOGIN_WINDOW_MINUTES (15); 0 switches it off.
   */
  test("the login counts wrong passwords and refuses at the limit (source scan)", () => {
    const source = readFileSync(path.join(actionsDir, "auth.ts"), "utf8");
    const login = source.slice(
      source.indexOf("export async function loginAction"),
      source.indexOf("export async function welcomeAction"),
    );
    expect(login).toMatch(/Too many wrong passwords/);
    expect(login.indexOf('rpc("login_try"')).toBeGreaterThan(0);
    expect(login.indexOf('rpc("login_try"')).toBeLessThan(
      login.indexOf("safeEqual(given, expected)"),
    );
    expect(login).toContain('rpc("login_succeeded"');
  });

  test("the limit is a setting, and the address is only ever a keyed hash", () => {
    expect(loginLimit({})).toEqual({
      maxWrong: 10,
      windowMinutes: 15,
      globalMaxWrong: 20,
      globalWindowMinutes: 5,
      addressHeader: "x-vercel-forwarded-for",
    });
    expect(
      loginLimit({ LOGIN_MAX_WRONG_PASSWORDS: "50", LOGIN_WINDOW_MINUTES: "5" }),
    ).toMatchObject({
      maxWrong: 50,
      windowMinutes: 5,
    });
    expect(loginLimit({ LOGIN_MAX_WRONG_PASSWORDS: "0" }).maxWrong).toBe(0);
    expect(loginLimit({ LOGIN_MAX_WRONG_PASSWORDS: "many" }).maxWrong).toBe(10);
    const hash = addressHash("203.0.113.7", SECRET);
    expect(hash).toMatch(/^[0-9a-f]{32}$/);
    expect(hash).not.toContain("203.0.113.7");
    expect(addressHash("203.0.113.7", SECRET)).toBe(hash);
    expect(addressHash("203.0.113.8", SECRET)).not.toBe(hash);
    expect(addressHash("203.0.113.7", "another-secret")).not.toBe(hash);
  });

  it("the database counts wrong passwords per address inside the window only", async () => {
    const { db } = await import("@/lib/db");
    const hash = addressHash(`zzaudit-${Math.random()}`, SECRET);
    const count = async (seconds: number) =>
      (await db().rpc("wrong_password_count", { p_ip_hash: hash, p_window_seconds: seconds })).data;
    expect(await count(900)).toBe(0);
    for (let i = 1; i <= 3; i++) {
      const noted = await db().rpc("note_wrong_password", {
        p_ip_hash: hash,
        p_window_seconds: 900,
      });
      expect(noted.error).toBeNull();
      expect(noted.data).toBe(i);
    }
    expect(await count(900)).toBe(3);
    expect(await count(0)).toBe(0); // outside the window nothing counts
    const other = addressHash(`zzaudit-${Math.random()}`, SECRET);
    expect(
      (await db().rpc("wrong_password_count", { p_ip_hash: other, p_window_seconds: 900 })).data,
    ).toBe(0);
    // The made-up rows are removed again (this table is not a permanent record).
    await db().from("login_failure").delete().eq("ip_hash", hash);
  });
});

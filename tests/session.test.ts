import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { actorKey, displayActor } from "@/lib/auth/actor-name";
import {
  SESSION_MAX_AGE_SECONDS,
  addressHash,
  loginLimit,
  newExpiry,
  newPersonId,
  safeEqual,
  signSession,
  verifySession,
  type Session,
} from "@/lib/auth/session";

const SECRET = "test-secret-for-the-session-cookie";
const session: Session = {
  name: "TEST Person",
  role: "salesperson",
  pid: "a1b2c3",
  exp: newExpiry(),
};

describe("the session cookie cannot be forged", () => {
  it("accepts a cookie we signed", () => {
    expect(verifySession(signSession(session, SECRET), SECRET)).toEqual(session);
  });

  it("rejects a changed name or role with the old signature", () => {
    const [, signature] = signSession(session, SECRET).split(".");
    const forged = Buffer.from(
      JSON.stringify({ ...session, name: "TEST Someone Else", role: "sales_lead" }),
    ).toString("base64url");
    expect(verifySession(`${forged}.${signature}`, SECRET)).toBeNull();
  });

  it("rejects a cookie signed with another secret, or with no signature", () => {
    const body = signSession(session, SECRET).split(".")[0];
    expect(verifySession(signSession(session, "another-secret"), SECRET)).toBeNull();
    expect(verifySession(body, SECRET)).toBeNull();
    expect(verifySession(`${body}.`, SECRET)).toBeNull();
    expect(verifySession(`${body}.AAAA`, SECRET)).toBeNull();
    expect(verifySession("", SECRET)).toBeNull();
    expect(verifySession(undefined, SECRET)).toBeNull();
  });

  it("rejects a signature that was cut short or padded", () => {
    const token = signSession(session, SECRET);
    expect(verifySession(token.slice(0, -1), SECRET)).toBeNull();
    expect(verifySession(`${token}A`, SECRET)).toBeNull();
    expect(verifySession(`${token}=`, SECRET)).toBeNull();
  });

  it("rejects an expired cookie, even with a good signature", () => {
    const old = signSession({ ...session, exp: Math.floor(Date.now() / 1000) - 10 }, SECRET);
    expect(verifySession(old, SECRET)).toBeNull();
  });

  it("lets nobody in when the server has no secret", () => {
    expect(verifySession(signSession(session, SECRET), undefined)).toBeNull();
    expect(verifySession(signSession(session, SECRET), "")).toBeNull();
    expect(() => signSession(session, "")).toThrow();
  });

  it("compares the password without accepting near matches", () => {
    expect(safeEqual("correct horse", "correct horse")).toBe(true);
    expect(safeEqual("correct horse", "correct hors")).toBe(false);
    expect(safeEqual("", "correct horse")).toBe(false);
  });
});

describe("how long a session lasts", () => {
  const NOW = Date.parse("2030-01-01T00:00:00Z");

  it("lasts 7 days from the moment it is written", () => {
    expect(newExpiry(NOW)).toBe(NOW / 1000 + 7 * 24 * 60 * 60);
    expect(SESSION_MAX_AGE_SECONDS).toBe(7 * 24 * 60 * 60);
  });

  it("is accepted up to its last second and refused after it", () => {
    const token = signSession({ ...session, exp: NOW / 1000 + 60 }, SECRET);
    expect(verifySession(token, SECRET, NOW + 60_000)).not.toBeNull();
    expect(verifySession(token, SECRET, NOW + 60_001)).toBeNull();
  });

  it("refuses a signed cookie with no expiry, or one that is not a number", () => {
    const { exp, ...noExpiry } = session;
    expect(exp).toBeGreaterThan(0);
    expect(verifySession(signSession(noExpiry as Session, SECRET), SECRET)).toBeNull();
    expect(
      verifySession(signSession({ ...session, exp: "2999" as unknown as number }, SECRET), SECRET),
    ).toBeNull();
  });
});

describe("what a signed cookie may say about the person", () => {
  const read = (content: Record<string, unknown>) =>
    verifySession(signSession({ exp: newExpiry(), ...content } as Session, SECRET), SECRET);

  it("counts a name without a person id as not chosen yet, so the person is asked once more", () => {
    expect(read({ name: "TEST Person", role: "salesperson", pid: null })).toMatchObject({
      name: null,
      role: null,
      pid: null,
    });
    expect(read({ name: "TEST Person", role: "salesperson" })).toMatchObject({
      name: null,
      role: null,
      pid: null,
    });
  });

  it("accepts only a person id of 6 small hex characters", () => {
    for (const pid of ["A1B2C3", "a1b2c", "a1b2c3d", "zzzzzz", "a1b2c3 ", 123456]) {
      expect(read({ name: "TEST Person", role: "salesperson", pid }), String(pid)).toMatchObject({
        name: null,
        role: null,
        pid: null,
      });
    }
  });

  it("gives no role to a blank name, and no role outside the two we know", () => {
    expect(read({ name: "   ", role: "sales_lead", pid: "a1b2c3" })).toMatchObject({
      name: null,
      role: null,
      pid: "a1b2c3",
    });
    expect(read({ name: "TEST Person", role: "admin", pid: "a1b2c3" })).toMatchObject({
      name: "TEST Person",
      role: null,
    });
    expect(read({ name: "TEST Person", role: "sales_lead", pid: "a1b2c3" })).toMatchObject({
      name: "TEST Person",
      role: "sales_lead",
    });
  });

  it("refuses signed content that is not JSON", () => {
    const body = Buffer.from("not json").toString("base64url");
    // Signed by us, so only the content is wrong.
    const signature = createHmac("sha256", SECRET).update(body).digest("base64url");
    expect(verifySession(`${body}.${signature}`, SECRET)).toBeNull();
  });
});

describe("telling two people with the same name apart", () => {
  it("gives every browser a person id in the shape the session accepts", () => {
    const ids = new Set(Array.from({ length: 50 }, () => newPersonId()));
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{6}$/);
    expect(ids.size).toBeGreaterThan(40);
  });

  it("saves the name with the id, and shows the name without it", () => {
    expect(actorKey("TEST Person", "a1b2c3")).toBe("TEST Person #a1b2c3");
    expect(displayActor(actorKey("TEST Person", "a1b2c3"))).toBe("TEST Person");
    expect(actorKey("TEST Person", "a1b2c3")).not.toBe(actorKey("TEST Person", "d4e5f6"));
  });

  it("shows text that has no id as it is, and nothing for nobody", () => {
    expect(displayActor("TEST Person")).toBe("TEST Person");
    expect(displayActor("Team #1 lead")).toBe("Team #1 lead");
    expect(displayActor("TEST Person #A1B2C3")).toBe("TEST Person #A1B2C3");
    expect(displayActor(null)).toBe("");
    expect(displayActor(undefined)).toBe("");
  });
});

describe("the limit on wrong passwords", () => {
  it("counts an address as a keyed hash: the same for the same address, never the address itself", () => {
    const hash = addressHash("192.0.2.10", SECRET);
    expect(hash).toBe(addressHash("192.0.2.10", SECRET));
    expect(hash).toMatch(/^[0-9a-f]{32}$/);
    expect(hash).not.toContain("192.0.2.10");
    expect(addressHash("192.0.2.11", SECRET)).not.toBe(hash);
    expect(addressHash("192.0.2.10", "another-secret")).not.toBe(hash);
  });

  it("is 10 tries in 15 minutes unless the settings say otherwise", () => {
    expect(loginLimit({})).toMatchObject({ maxWrong: 10, windowMinutes: 15 });
    expect(
      loginLimit({ LOGIN_MAX_WRONG_PASSWORDS: "3", LOGIN_WINDOW_MINUTES: "60" }),
    ).toMatchObject({ maxWrong: 3, windowMinutes: 60 });
  });

  it("can be switched off with 0 tries, but its window is never shorter than a minute", () => {
    expect(loginLimit({ LOGIN_MAX_WRONG_PASSWORDS: "0", LOGIN_WINDOW_MINUTES: "0" })).toMatchObject(
      { maxWrong: 0, windowMinutes: 1 },
    );
  });

  it("has a second limit for everyone together: 20 tries in 5 minutes, twice the address limit unless set", () => {
    expect(loginLimit({})).toMatchObject({ globalMaxWrong: 20, globalWindowMinutes: 5 });
    expect(loginLimit({ LOGIN_MAX_WRONG_PASSWORDS: "3" }).globalMaxWrong).toBe(6);
    expect(
      loginLimit({ LOGIN_GLOBAL_MAX_WRONG: "40", LOGIN_GLOBAL_WINDOW_MINUTES: "0" }),
    ).toMatchObject({ globalMaxWrong: 40, globalWindowMinutes: 1 });
  });

  it("reads the address from the platform's header: Vercel's unless the setting names another", () => {
    expect(loginLimit({}).addressHeader).toBe("x-vercel-forwarded-for");
    expect(loginLimit({ LOGIN_ADDRESS_HEADER: " CF-Connecting-IP " }).addressHeader).toBe(
      "cf-connecting-ip",
    );
    expect(loginLimit({ LOGIN_ADDRESS_HEADER: "not a header" }).addressHeader).toBe(
      "x-vercel-forwarded-for",
    );
  });

  it("ignores a setting that is not a whole number of 0 or more", () => {
    for (const bad of ["", "  ", "-1", "2.5", "many"]) {
      expect(
        loginLimit({ LOGIN_MAX_WRONG_PASSWORDS: bad, LOGIN_WINDOW_MINUTES: bad }),
        bad,
      ).toMatchObject({ maxWrong: 10, windowMinutes: 15 });
    }
  });
});

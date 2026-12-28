import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { register } from "../../instrumentation";
import { REAL_CALLS_REFUSED, callsAreSimulated } from "./mode";

describe("the tool contacts nobody: every call is simulated", () => {
  it("is the default, and the value true says the same", () => {
    expect(callsAreSimulated({})).toBe(true);
    expect(callsAreSimulated({ CALLS_ARE_SIMULATED: "" })).toBe(true);
    expect(callsAreSimulated({ CALLS_ARE_SIMULATED: " TRUE " })).toBe(true);
  });

  it("refuses the value false with a clear message", () => {
    expect(() => callsAreSimulated({ CALLS_ARE_SIMULATED: "false" })).toThrow(REAL_CALLS_REFUSED);
    expect(REAL_CALLS_REFUSED).toContain("real calls are not built in this prototype");
  });

  it("refuses any other value too, instead of guessing", () => {
    for (const value of ["0", "no", "off", "real"])
      expect(() => callsAreSimulated({ CALLS_ARE_SIMULATED: value }), value).toThrow(
        /Real calls are not built/,
      );
  });

  it("stops the server at start-up when the setting asks for real calls", () => {
    const before = process.env.CALLS_ARE_SIMULATED;
    try {
      process.env.CALLS_ARE_SIMULATED = "false";
      expect(() => register()).toThrow(REAL_CALLS_REFUSED);
      delete process.env.CALLS_ARE_SIMULATED;
      expect(() => register()).not.toThrow();
    } finally {
      if (before === undefined) delete process.env.CALLS_ARE_SIMULATED;
      else process.env.CALLS_ARE_SIMULATED = before;
    }
  });

  it("is what the call screen saves: no call is started with a literal flag", () => {
    const source = readFileSync(path.join(__dirname, "../actions/calls.ts"), "utf8");
    expect(source).toContain("isSimulated = callsAreSimulated()");
    expect(source).toContain("p_is_simulated: isSimulated");
    expect(source).not.toMatch(/p_is_simulated:\s*(true|false)/);
  });
});

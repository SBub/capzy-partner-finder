/**
 * This prototype contacts nobody. Every call started from a screen is saved as a simulated call:
 * the salesperson reads the script to a made-up accountant, and nothing leaves the building.
 *
 * That rule is one server setting, CALLS_ARE_SIMULATED, so it is stated instead of implied:
 *   not set, or "true"   every call is saved as simulated (the only mode that exists)
 *   "false"              refused. The server does not start, and no call can be started.
 *
 * Real calls are not built: there is no check of the number against the do-not-call register by
 * the tool itself, no consent wording for a real recording, and no review of a real "do not
 * contact" request. A real "do not contact" record (the permanent one) is written only by a call
 * that is not simulated, so it does not exist in this prototype either.
 */
export const REAL_CALLS_REFUSED =
  "CALLS_ARE_SIMULATED=false is refused: real calls are not built in this prototype. Remove the setting or set it to true.";

/** True, or an error. Any value other than "true" and "false" is a mistake and is refused as well. */
export function callsAreSimulated(env: Record<string, string | undefined> = process.env): true {
  const value = (env.CALLS_ARE_SIMULATED ?? "").trim().toLowerCase();
  if (value === "" || value === "true") return true;
  if (value === "false") throw new Error(REAL_CALLS_REFUSED);
  throw new Error(
    `CALLS_ARE_SIMULATED must be "true" or left out (found "${value}"). Real calls are not built in this prototype.`,
  );
}

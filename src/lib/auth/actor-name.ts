/**
 * The actor text, and how a screen shows it. Pure: no imports, so server code and browser
 * components use this one file.
 */

/** A person id: 6 characters, 0-9 and a-f. Short on purpose: it only has to separate people who typed the same name. */
export const PERSON_ID = /^[0-9a-f]{6}$/;

/**
 * The actor text saved on reservations, calls, results and approvals: the name plus the person id,
 * "Alex #3fa9c1". Two people who both typed "Alex" are two different actors to the database.
 */
export function actorKey(name: string, pid: string): string {
  return `${name} #${pid}`;
}

/** What a screen shows for a saved actor text: the name only, without the id. Text without an id is returned as it is. */
export function displayActor(actor: string | null | undefined): string {
  if (!actor) return "";
  return actor.replace(/ #[0-9a-f]{6}$/, "");
}

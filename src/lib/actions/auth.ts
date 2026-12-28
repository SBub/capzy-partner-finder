"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { clearSession, getSession, writeSession } from "@/lib/auth/server";
import { ROLES, addressHash, loginLimit, safeEqual, type Role } from "@/lib/auth/session";
import { db } from "@/lib/db";
import type { FormState } from "./options";

/**
 * The address the request came from. Used only as a keyed hash.
 * It is read from the header the hosting platform sets itself and a client cannot overwrite
 * (LOGIN_ADDRESS_HEADER; on Vercel "x-vercel-forwarded-for"), then from "x-real-ip". The plain
 * "x-forwarded-for" header can be written by whoever sends the request, so it is used only when
 * neither of the two exists (a laptop without a platform in front).
 */
async function requestAddress(): Promise<string> {
  const h = await headers();
  const first = (value: string | null) => value?.split(",")[0]?.trim() || null;
  return (
    first(h.get(loginLimit().addressHeader)) ??
    first(h.get("x-real-ip")) ??
    first(h.get("x-forwarded-for")) ??
    "unknown"
  );
}

export async function loginAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const expected = process.env.APP_PASSWORD;
  const secret = process.env.SESSION_SECRET;
  if (!expected || !secret) {
    return {
      error:
        "The tool is not set up yet: the password or the session secret is missing on the server.",
    };
  }
  // The limit on wrong passwords. The try is counted in the database BEFORE the password is looked
  // at, in one step, so tries sent at the same instant cannot all slip through, and it holds across
  // server instances. Per address: LOGIN_MAX_WRONG_PASSWORDS in LOGIN_WINDOW_MINUTES. For everyone
  // together (a guesser who changes address): LOGIN_GLOBAL_MAX_WRONG in LOGIN_GLOBAL_WINDOW_MINUTES.
  // If the database cannot be asked, the login still works: the limit must never lock the owner out.
  const limit = loginLimit();
  const ipHash = addressHash(await requestAddress(), secret);
  const tooMany = `Too many wrong passwords from this address. Please wait ${limit.windowMinutes} minutes and try again.`;
  let tries = 0;
  if (limit.maxWrong > 0) {
    const asked = await db()
      .rpc("login_try", {
        p_ip_hash: ipHash,
        p_window_seconds: limit.windowMinutes * 60,
        p_max: limit.maxWrong,
        p_global_window_seconds: limit.globalWindowMinutes * 60,
        p_global_max: limit.globalMaxWrong,
      })
      .then(
        (r) => r,
        () => null,
      );
    const answer =
      asked && !asked.error
        ? (asked.data as { allowed: boolean; reason: string | null; tries: number })
        : null;
    if (answer && !answer.allowed) {
      return {
        error:
          answer.reason === "everyone"
            ? `Too many wrong passwords right now. Please wait ${limit.globalWindowMinutes} minutes and try again.`
            : tooMany,
      };
    }
    tries = answer?.tries ?? 0;
  }
  const given = String(formData.get("password") ?? "");
  // The password is compared in constant time and never written to a log.
  if (!safeEqual(given, expected)) {
    if (limit.maxWrong > 0 && tries >= limit.maxWrong)
      return { error: `That password is not right. ${tooMany}` };
    return { error: "That password is not right." };
  }
  // A right password: the tries of this address were not wrong guesses.
  if (limit.maxWrong > 0) {
    await db()
      .rpc("login_succeeded", { p_ip_hash: ipHash })
      .then(
        () => null,
        () => null,
      );
  }
  await writeSession(null, null);
  redirect("/welcome");
}

export async function welcomeAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const session = await getSession();
  if (!session) redirect("/login");
  const name = String(formData.get("name") ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const role = String(formData.get("role") ?? "") as Role;
  if (name.length < 2 || name.length > 40)
    return { error: "Please type your name (2 to 40 characters)." };
  if (!ROLES.includes(role)) return { error: "Please choose Salesperson or Sales lead." };
  await writeSession(name, role);
  redirect("/");
}

export async function signOutAction(): Promise<void> {
  await clearSession();
  redirect("/login");
}

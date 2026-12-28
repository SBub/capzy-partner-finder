"use client";
import { useActionState } from "react";
import { loginAction, welcomeAction } from "@/lib/actions/auth";
import type { FormState } from "@/lib/actions/options";
import { btnPrimary, checkRow, errorBox, input, label } from "./ui";

const empty: FormState = {};

export function LoginForm() {
  const [state, action, pending] = useActionState(loginAction, empty);
  return (
    <form action={action} className="space-y-4">
      <div>
        <label htmlFor="password" className={label}>
          Password
        </label>
        <input
          id="password"
          name="password"
          type="password"
          required
          autoComplete="current-password"
          className={input}
        />
      </div>
      {state.error ? (
        <p role="alert" className={errorBox}>
          {state.error}
        </p>
      ) : null}
      <button type="submit" disabled={pending} className={btnPrimary}>
        {pending ? "Checking" : "Continue"}
      </button>
    </form>
  );
}

export function WelcomeForm() {
  const [state, action, pending] = useActionState(welcomeAction, empty);
  return (
    <form action={action} className="space-y-4">
      <div>
        <label htmlFor="name" className={label}>
          Your name
        </label>
        <input
          id="name"
          name="name"
          type="text"
          required
          minLength={2}
          maxLength={40}
          autoComplete="name"
          className={input}
        />
        <p className="mt-1 text-sm text-stone-600">
          It is saved with every call you start, so two people never call the same firm.
        </p>
      </div>
      <fieldset>
        <legend className={label}>Your role</legend>
        <div className="mt-2 space-y-2 text-sm">
          <label className={checkRow}>
            <input type="radio" name="role" value="salesperson" required />
            <span>
              Salesperson
              <span className="block font-normal text-ink-soft">
                Calls firms and saves the results.
              </span>
            </span>
          </label>
          <label className={checkRow}>
            <input type="radio" name="role" value="sales_lead" required />
            <span>
              Sales lead
              <span className="block font-normal text-ink-soft">
                Also runs simulated calls for a list and approves script changes.
              </span>
            </span>
          </label>
        </div>
        <p className="mt-2 text-sm text-stone-600">
          To change role later, sign out and sign in again.
        </p>
      </fieldset>
      {state.error ? (
        <p role="alert" className={errorBox}>
          {state.error}
        </p>
      ) : null}
      <button type="submit" disabled={pending} className={btnPrimary}>
        {pending ? "Saving" : "Start"}
      </button>
    </form>
  );
}

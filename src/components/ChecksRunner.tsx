"use client";
import { useActionState } from "react";
import { runChecksAction, type ChecksState } from "@/lib/actions/calls";
import type { City } from "@/lib/queries/firms";
import { Select } from "./Select";
import { PILL_TONE, btnPrimary, errorBox, pill } from "./ui";

const empty: ChecksState = {};
const STATUS: Record<string, { text: string; tone: string }> = {
  pass: { text: "Pass", tone: "good" },
  fail: { text: "Fail", tone: "bad" },
  not_run: { text: "Not run", tone: "neutral" },
};

export function ChecksRunner({ cities, initialCity }: { cities: City[]; initialCity: string }) {
  const [state, action, pending] = useActionState(runChecksAction, empty);
  const cityLabel =
    cities.find((city) => city.cityKey === state.cityKey)?.cityLabel ?? state.cityKey;
  return (
    <div className="space-y-4">
      <form action={action} className="flex flex-wrap items-end gap-3">
        <Select
          label="City"
          name="cityKey"
          required
          className="min-w-52"
          defaultValue={initialCity}
          options={cities.map((city) => ({ value: city.cityKey, label: city.cityLabel }))}
        />
        <button type="submit" disabled={pending || cities.length === 0} className={btnPrimary}>
          {pending ? "Running the checks" : "Run the checks"}
        </button>
      </form>
      {pending ? (
        <p role="status" className="text-sm text-stone-700">
          Running. Opening every source link again can take a minute.
        </p>
      ) : null}
      {state.error ? (
        <p role="alert" className={errorBox}>
          {state.error}
        </p>
      ) : null}
      {state.results ? (
        <div>
          <p role="status" className="mb-2 text-sm text-stone-700">
            Results for {cityLabel}: {state.results.filter((r) => r.status === "pass").length}{" "}
            passed, {state.results.filter((r) => r.status === "fail").length} failed,{" "}
            {state.results.filter((r) => r.status === "not_run").length} not run.
          </p>
          <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200 bg-white">
            {state.results.map((check) => {
              const status = STATUS[check.status] ?? STATUS.not_run;
              return (
                <li key={check.id} className="flex gap-3 px-4 py-3 text-sm">
                  <span className={`${pill} ${PILL_TONE[status.tone]} h-fit`}>{status.text}</span>
                  <div>
                    <p className="font-medium">{check.title}</p>
                    <p className="whitespace-pre-line text-stone-700">{check.detail}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

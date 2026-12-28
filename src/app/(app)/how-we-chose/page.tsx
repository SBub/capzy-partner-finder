import { displayActor } from "@/lib/auth/actor-name";
import { AppLink as Link } from "@/components/AppLink";
import { Suspense } from "react";
import { settingText } from "@/components/screen-text";
import { Loading, LinesSkeleton } from "@/components/Skeleton";
import { btn, card, errorBox, h1, h2, link, muted } from "@/components/ui";
import { requireActor } from "@/lib/auth/server";
import { getListRules, type ListRules } from "@/lib/queries/calls";
import { formatDay } from "@/lib/queries/format";

export default function HowWeChosePage() {
  return (
    <div className="max-w-3xl space-y-5">
      <header>
        <h1 className={h1}>How we chose</h1>
        <p className={muted}>
          The order of the list is our starting guess, not a score.{" "}
          <Link href="/" className={link}>
            Back to the list
          </Link>
        </p>
      </header>

      <section className={card} aria-labelledby="assumptions">
        <h2 id="assumptions" className={h2}>
          What we assume
        </h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
          <li>We have not spoken to the sales team yet, so the ranking is our best first guess.</li>
          <li>
            Client numbers are estimates from public addresses. They are always labelled
            &quot;estimate&quot;.
          </li>
          <li>
            Accountants who are on neither Companies House nor Google are missing from the list.
          </li>
        </ul>
      </section>

      <section className={card} aria-labelledby="want">
        <h2 id="want" className={h2}>
          Which firms we want
        </h2>
        <p className="mt-2 text-sm">
          Accounting firms with many clients who are likely to need a loan, and a reason to say yes.
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
          <li>
            Many active companies registered at the firm&apos;s address (an estimate; shared and
            virtual offices are left out).
          </li>
          <li>
            Those companies work in Capzy&apos;s 9 sectors (an estimate, from their business type
            codes).
          </li>
          <li>
            The firm&apos;s own website says it serves those sectors (a fact, with the exact words
            and a link).
          </li>
          <li>The firm is independent, so the owner can decide.</li>
          <li>No finance offer was found on its website.</li>
        </ul>
        <p className="mt-2 text-sm">
          Left out: closed or dormant firms, firms we can&apos;t confirm are real accountants,
          national chains, and firms that already broker finance.
        </p>
      </section>

      <section className={card} aria-labelledby="order">
        <h2 id="order" className={h2}>
          How the order is made
        </h2>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm">
          <li>
            Yes or no checks: active, a real accounting firm, independent, not a finance broker.
          </li>
          <li>Order by one visible number: estimated clients in Capzy&apos;s 9 sectors.</li>
          <li>The reason is shown next to each firm.</li>
          <li>
            The rules improve after each group of 20, when the sales lead approves a change. A score
            per firm comes later.
          </li>
        </ol>
        <p className="mt-2 text-sm">
          Each group mixes solo accountants and small teams, the best of each, so we can see which
          type works better. With 20 firms this is a first signal, not proof. If too few good firms
          of one type are found, the list shows fewer and says so.
        </p>
        <p className="mt-2 text-sm">
          Rules decide the order, not an AI. The AI only reads a firm&apos;s website and must give
          the exact words for every answer. No exact words means &quot;not found&quot;.
        </p>
      </section>

      <section className={card} aria-labelledby="promises">
        <h2 id="promises" className={h2}>
          What this tool never does
        </h2>
        <p className="mt-2 text-sm">
          This tool never dials a number and never sends a message. People call from their own
          phone.
        </p>
      </section>

      <section className={card} aria-labelledby="rules">
        <h2 id="rules" className={h2}>
          List rules in use now
        </h2>
        <Suspense
          fallback={
            <Loading what="the rules">
              <LinesSkeleton lines={5} className="mt-3" />
            </Loading>
          }
        >
          <LiveRules />
        </Suspense>
      </section>

      <section className={card} aria-labelledby="checks">
        <h2 id="checks" className={h2}>
          How we check this list
        </h2>
        <p className="mt-2 text-sm">
          Eleven checks back the promises on this page: nothing invented, nobody contacted, no city
          written into the code. They are for whoever looks after the tool, not for the calls.
        </p>
        <p className="mt-3">
          <Link href="/checks" className={btn}>
            Open the checks
          </Link>
        </p>
      </section>
    </div>
  );
}

async function LiveRules() {
  await requireActor();
  let rules: ListRules | null = null;
  let readError: string | null = null;
  try {
    rules = await getListRules();
  } catch (error) {
    readError = error instanceof Error ? error.message : "unknown error";
  }
  if (readError)
    return (
      <p role="alert" className={`${errorBox} mt-2`}>
        The rules could not be read: {readError}
      </p>
    );
  if (!rules)
    return (
      <p className="mt-2 text-sm text-stone-600">
        No list rules are saved yet. They are added with the first search.
      </p>
    );
  const settings =
    rules.settings && typeof rules.settings === "object"
      ? Object.entries(rules.settings as Record<string, unknown>)
      : [];
  return (
    <div className="mt-2 text-sm">
      <p>
        Version {rules.version}, approved by {displayActor(rules.approvedBy)} on{" "}
        {formatDay(rules.approvedAt)}.
      </p>
      {rules.changeSummary ? <p className="mt-1">{rules.changeSummary}</p> : null}
      <dl className="mt-2 divide-y divide-stone-100">
        {settings.map(([key, value]) => (
          <div key={key} className="flex flex-wrap gap-x-3 py-1.5">
            <dt className="font-medium">{key.replaceAll("_", " ")}</dt>
            <dd className="text-stone-800">{settingText(value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

import { AppLink as Link } from "@/components/AppLink";
import { Suspense } from "react";
import { HeaderMenu } from "@/components/HeaderMenu";
import { signOutAction } from "@/lib/actions/auth";
import { getSession } from "@/lib/auth/server";
import { ROLE_LABEL } from "@/lib/auth/session";
import { openProposalsCount } from "@/lib/learning";

async function Who() {
  const session = await getSession();
  if (!session?.name) return null;
  return (
    <span className="text-sm text-ink-soft">
      {session.name}
      {session.role ? `, ${ROLE_LABEL[session.role]}` : ""}
    </span>
  );
}

// In the small-screen menu every link is a full row, tall enough for a finger.
const navLink =
  "rounded text-ink underline-offset-4 hover:text-leaf hover:underline max-md:flex max-md:min-h-11 max-md:items-center";

/**
 * "Script" in the menu, for a sales lead only: the page is where script changes are decided, and the page
 * itself refuses everyone else. The number is the in-app notice of how many suggestions wait for a decision.
 * It is the only notification there is: the tool sends no email and no message.
 */
async function ScriptLink() {
  const session = await getSession();
  if (session?.role !== "sales_lead") return null;
  let count = 0;
  try {
    count = await openProposalsCount();
  } catch {
    // the menu must never break because of the number
  }
  return (
    <Link href="/script" className={navLink}>
      Script{count > 0 ? <ScriptCount count={count} /> : null}
    </Link>
  );
}

function ScriptCount({ count }: { count: number }) {
  return (
    <span className="ml-1.5 inline-flex min-w-5 items-center justify-center rounded-full bg-lime px-1.5 text-xs leading-5 font-bold text-ink">
      {count}
      <span className="sr-only">
        {" "}
        {count === 1 ? "script suggestion waits" : "script suggestions wait"} for your decision
      </span>
    </span>
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <header className="border-b border-line-soft bg-surface">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 max-md:py-1.5">
          <span className="font-display text-lg font-extrabold tracking-[-0.03em] text-ink">
            Capzy partner finder
          </span>
          <HeaderMenu>
            <nav
              aria-label="Main"
              className="flex gap-5 text-[15px] font-semibold max-md:flex-col max-md:gap-0 max-md:pt-1"
            >
              <Link href="/" className={navLink}>
                Firms
              </Link>
              <Suspense fallback={null}>
                <ScriptLink />
              </Suspense>
              <Link href="/results" className={navLink}>
                Results
              </Link>
            </nav>
            <div className="ml-auto flex items-center gap-3 max-md:ml-0 max-md:justify-between max-md:border-t max-md:border-line-soft max-md:pt-1">
              <Suspense fallback={null}>
                <Who />
              </Suspense>
              <form action={signOutAction}>
                <button
                  type="submit"
                  className="text-sm font-semibold text-leaf underline underline-offset-2 hover:text-leaf-strong max-md:min-h-11"
                >
                  Sign out
                </button>
              </form>
            </div>
          </HeaderMenu>
        </div>
        {/* The one statement about simulation, on every screen. The pages themselves do not repeat it. */}
        <div className="border-t border-line-soft bg-page">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-1 text-xs text-ink-soft">
            <p role="note">Prototype: all calls are simulated. Nobody is contacted.</p>
            {/* Only where the footer, which has this link, is hidden: the pages that fill the window. */}
            <Link
              href="/how-we-chose"
              className="strip-link font-semibold text-leaf underline underline-offset-2 hover:text-leaf-strong"
            >
              How we chose
            </Link>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
      <footer className="mx-auto max-w-6xl px-4 pt-4 pb-8 text-xs text-ink-faint">
        Internal tool for Capzy&apos;s sales team. Prototype.{" "}
        <Link
          href="/how-we-chose"
          className="font-semibold text-leaf underline underline-offset-2 hover:text-leaf-strong"
        >
          How we chose
        </Link>
      </footer>
    </>
  );
}

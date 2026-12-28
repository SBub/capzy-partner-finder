"use client";
import Link, { useLinkStatus } from "next/link";
import type { ComponentProps } from "react";

/** A thin bar at the top of the window. Always rendered at a fixed size, so showing it moves nothing. */
export function TopBar({ pending }: { pending: boolean }) {
  return <span aria-hidden="true" className={`nav-bar ${pending ? "is-pending" : ""}`} />;
}

function LinkPending() {
  const { pending } = useLinkStatus();
  return <TopBar pending={pending} />;
}

/**
 * The link used for every move inside the app: a client-side navigation (no page reload),
 * with the top bar shown while the next screen is not ready yet. A prefetched screen skips the bar.
 */
export function AppLink({ children, ...props }: ComponentProps<typeof Link>) {
  return (
    <Link {...props}>
      {children}
      <LinkPending />
    </Link>
  );
}

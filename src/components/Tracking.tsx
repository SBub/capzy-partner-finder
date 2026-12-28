"use client";
import { useEffect, type ReactNode } from "react";
import { track } from "@/lib/analytics/client";
import type { AnalyticsEvent, AnalyticsEvents } from "@/lib/analytics/events";
import { link } from "./ui";

type AnyEvent = { [E in AnalyticsEvent]: { event: E; props: AnalyticsEvents[E] } }[AnalyticsEvent];

function send(item: AnyEvent) {
  track(item.event, item.props as never);
}

/** Sends one usage event when something is shown on screen. */
export function TrackOnMount(item: AnyEvent) {
  const json = JSON.stringify(item);
  useEffect(() => {
    send(JSON.parse(json) as AnyEvent);
  }, [json]);
  return null;
}

/** A link to the place a fact came from. Opens in a new tab and counts the click. */
export function SourceLink({
  href,
  firmId,
  factKey,
  source,
  children,
}: {
  href: string;
  firmId: string;
  factKey: string;
  source: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={link}
      onClick={() => track("source_link_opened", { firm_id: firmId, fact_key: factKey, source })}
    >
      {children}
    </a>
  );
}

/** A fold-out block that counts the first time it is opened. */
export function TrackedDetails({
  summary,
  onOpen,
  children,
  className,
}: {
  summary: ReactNode;
  onOpen: AnyEvent;
  children: ReactNode;
  className?: string;
}) {
  return (
    <details
      className={className}
      onToggle={(event) => {
        if (event.currentTarget.open) send(onOpen);
      }}
    >
      <summary className="font-medium text-stone-900">{summary}</summary>
      {children}
    </details>
  );
}

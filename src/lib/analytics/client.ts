"use client";
import posthog from "posthog-js";
import { cleanProps, isAllowedEvent, type AnalyticsEvent, type AnalyticsEvents } from "./events";

let state: "off" | "ready" | "waiting" = "waiting";
let warned = false;

function anonymousId(): string | null {
  const match = document.cookie.match(/(?:^|;\s*)pf_aid=([0-9a-fA-F-]{36})/);
  return match ? match[1] : null;
}

/** Starts PostHog once, only when a key is set and the anonymous id cookie exists. Otherwise does nothing. */
export function initAnalytics(): boolean {
  if (state === "ready") return true;
  if (state === "off" || typeof window === "undefined") return false;
  const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) {
    state = "off";
    if (process.env.NODE_ENV === "development" && !warned) {
      warned = true;
      console.warn("NEXT_PUBLIC_POSTHOG_KEY is not set: product analytics is switched off.");
    }
    return false;
  }
  const id = anonymousId();
  if (!id) return false; // not signed in yet: try again on the next event
  try {
    posthog.init(key, {
      api_host: process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://eu.i.posthog.com",
      defaults: "2026-05-30",
      bootstrap: { distinctID: id },
      // We never call identify(), so no person profile is ever created.
      person_profiles: "identified_only",
      // Nothing on the screen is captured: the pages show firm and people's names.
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      disable_session_recording: true,
      disable_surveys: true,
      capture_dead_clicks: false,
      capture_heatmaps: false,
      capture_exceptions: false,
      capture_performance: false,
      rageclick: false,
      advanced_disable_flags: true,
      persistence: "memory",
      before_send: (event) => {
        if (!event || !isAllowedEvent(event.event)) return null;
        if (event.properties) delete event.properties.$title;
        return event;
      },
    });
    state = "ready";
    return true;
  } catch {
    state = "off";
    return false;
  }
}

/** The one way the browser sends a usage event. Never throws. */
export function track<E extends AnalyticsEvent>(event: E, props: AnalyticsEvents[E]): void {
  try {
    if (!initAnalytics()) return;
    posthog.capture(event, cleanProps(props));
  } catch {
    // analytics may be lost; the tool keeps working
  }
}

import type { ReactNode } from "react";
import { h1 } from "./ui";

/** One grey block that stands in for a piece of content while it loads. Size it with classes. */
export function Skeleton({ className = "" }: { className?: string }) {
  return <span aria-hidden="true" className={`skeleton block ${className}`} />;
}

/** Wraps the blocks of one loading area: announced once as "Loading ...", the blocks themselves are hidden from readers. */
export function Loading({
  what,
  className,
  children,
}: {
  what: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div role="status" aria-busy="true" className={className}>
      <span className="sr-only">Loading {what}</span>
      {children}
    </div>
  );
}

const CARD = "rounded-card border border-line-soft bg-surface p-5";

/** A few lines of text. */
export function LinesSkeleton({
  lines = 3,
  className = "",
}: {
  lines?: number;
  className?: string;
}) {
  const widths = ["w-11/12", "w-4/5", "w-2/3", "w-3/4", "w-1/2"];
  return (
    <span className={`block space-y-2.5 ${className}`}>
      {Array.from({ length: lines }, (_, index) => (
        <Skeleton key={index} className={`h-3.5 ${widths[index % widths.length]}`} />
      ))}
    </span>
  );
}

/** Above the Firms list: the headline, the four numbers, then the strip of opening lines. */
export function FirmsHeaderSkeleton() {
  return (
    <Loading what="the summary of the list" className="mb-6 space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
        <div className="min-w-[18rem] flex-1 space-y-2.5">
          <Skeleton className="h-8 w-80 max-w-full" />
          <Skeleton className="h-3.5 w-11/12" />
          <Skeleton className="h-3.5 w-2/3" />
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[0, 1, 2, 3].map((index) => (
            <div
              key={index}
              className="min-w-36 rounded-card border border-line-soft bg-surface px-4 py-3"
            >
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="mt-2 h-6 w-14" />
            </div>
          ))}
        </div>
      </div>
      <div className="rounded-card border border-line-soft bg-surface px-4 pt-3 pb-1">
        <Skeleton className="h-5 w-40" />
        {Array.from({ length: 5 }, (_, index) => (
          <div
            key={index}
            className="flex items-start gap-3 border-b border-stone-100 py-2.5 last:border-0"
          >
            <Skeleton className="h-4 w-48 shrink-0" />
            <span className="block flex-1 space-y-1.5">
              <Skeleton className="h-4 w-11/12" />
              <Skeleton className="h-3 w-2/3" />
            </span>
          </div>
        ))}
      </div>
    </Loading>
  );
}

/** The Firms list: the title and the four fields, then the table with twenty rows of the real height. */
export function FirmsListSkeleton() {
  return (
    <Loading what="the list of firms" className="space-y-3">
      <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
        <p className={`${h1} mr-2 leading-9`}>Firms</p>
        {["w-48", "w-28", "w-36", "w-40"].map((width, index) => (
          <span key={index} className={`block ${width}`}>
            <Skeleton className="mb-1.5 h-3.5 w-10" />
            <Skeleton className="h-9 w-full rounded-field" />
          </span>
        ))}
      </div>
      <div className="overflow-hidden rounded-card border border-line-soft bg-surface">
        <div className="h-[37px] bg-mint" />
        {Array.from({ length: 20 }, (_, index) => (
          <div
            key={index}
            className="flex h-10 items-center gap-6 border-b border-stone-100 px-3 last:border-0"
          >
            <Skeleton className="ml-4 h-4 w-4" />
            <span className="block flex-1">
              <Skeleton
                className={`h-4 ${index % 3 === 0 ? "w-56" : index % 3 === 1 ? "w-44" : "w-64"}`}
              />
            </span>
            <Skeleton className="h-4 w-14" />
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-4 w-24" />
            <Skeleton className="mr-2 h-4 w-28" />
          </div>
        ))}
      </div>
    </Loading>
  );
}

/**
 * The firm page: back line, name and chips, the tab row, then the two cards of the Call tab.
 * It uses the same fixed frame as the real page, so nothing moves when the content arrives.
 */
export function FirmPageSkeleton() {
  return (
    <Loading
      what="the firm"
      className="fill-page space-y-3 desk:flex desk:h-full desk:min-h-0 desk:flex-col"
    >
      <div className="space-y-2 desk:flex-none">
        <div className="flex h-4 items-center justify-between">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-3 w-28" />
        </div>
        <div className="flex h-9 flex-wrap items-center gap-x-3">
          <Skeleton className="h-7 w-72" />
          <Skeleton className="h-6 w-20 rounded-full" />
          <Skeleton className="h-6 w-12 rounded-full" />
          <Skeleton className="h-6 w-36 rounded-full" />
        </div>
      </div>
      <div className="desk:flex desk:min-h-[360px] desk:flex-1 desk:flex-col">
        <div className="flex h-[38px] items-center gap-6 border-b border-line px-3 desk:flex-none">
          <Skeleton className="h-4 w-8" />
          <Skeleton className="h-4 w-14" />
          <Skeleton className="h-4 w-14" />
        </div>
        <div className="grid items-start gap-4 pt-4 desk:min-h-0 desk:flex-1 desk:grid-cols-2 desk:grid-rows-[minmax(0,1fr)]">
          <div className={`${CARD} space-y-4`}>
            <Skeleton className="h-8 w-52" />
            <LinesSkeleton lines={2} className="w-2/3" />
            <Skeleton className="h-8 w-64" />
            <LinesSkeleton lines={2} />
            <Skeleton className="h-11 w-40 rounded-full" />
          </div>
          <div className={`${CARD} space-y-4 desk:max-h-full desk:overflow-hidden`}>
            <Skeleton className="h-5 w-44" />
            {Array.from({ length: 5 }, (_, index) => (
              <span key={index} className="block space-y-1.5">
                <Skeleton className="h-3 w-28" />
                <Skeleton className={index % 2 === 0 ? "h-16 w-full" : "h-11 w-full"} />
              </span>
            ))}
          </div>
        </div>
      </div>
    </Loading>
  );
}

/** The call page: heading lines and the two cards. */
export function CallSkeleton() {
  return (
    <Loading what="the call" className="space-y-4 desk:flex desk:min-h-0 desk:flex-1 desk:flex-col">
      <div className="space-y-2 desk:flex-none">
        <Skeleton className="h-7 w-80" />
        <Skeleton className="h-3.5 w-96" />
      </div>
      <div className="grid items-start gap-5 desk:min-h-80 desk:flex-1 desk:grid-cols-2 desk:grid-rows-[minmax(0,1fr)]">
        <div className={`${CARD} space-y-4 desk:max-h-full desk:overflow-hidden`}>
          <Skeleton className="h-5 w-44" />
          {Array.from({ length: 5 }, (_, index) => (
            <span key={index} className="block space-y-1.5">
              <Skeleton className="h-3 w-28" />
              <Skeleton className="h-14 w-full" />
            </span>
          ))}
        </div>
        <div className={`${CARD} space-y-4`}>
          <Skeleton className="h-5 w-24" />
          <LinesSkeleton lines={5} />
          <Skeleton className="h-11 w-40 rounded-full" />
        </div>
      </div>
    </Loading>
  );
}

/** Cards of text, for pages that are mostly reading (How we chose, Checks, Results). */
export function CardsSkeleton({
  what,
  cards = 3,
  title = false,
}: {
  what: string;
  cards?: number;
  title?: boolean;
}) {
  return (
    <Loading what={what} className="max-w-3xl space-y-5">
      {title ? (
        <div className="space-y-2">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-3.5 w-96 max-w-full" />
        </div>
      ) : null}
      {Array.from({ length: cards }, (_, index) => (
        <div key={index} className={CARD}>
          <Skeleton className="h-5 w-48" />
          <LinesSkeleton lines={index % 2 === 0 ? 4 : 3} className="mt-3" />
        </div>
      ))}
    </Loading>
  );
}

/** The Script page: the title, decision cards on the left, the script as reference on the right. */
export function ScriptSkeleton() {
  return (
    <Loading what="the script" className="space-y-3">
      <Skeleton className="h-8 w-28" />
      <div className="grid items-start gap-6 min-[1100px]:grid-cols-[minmax(0,1fr)_minmax(0,25rem)]">
        <div className="space-y-3">
          <Skeleton className="h-5 w-36" />
          {[0, 1].map((index) => (
            <div key={index} className={`${CARD} space-y-3`}>
              <Skeleton className="h-4 w-64" />
              <Skeleton className="h-3 w-40" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-20 w-full" />
              <span className="flex gap-2">
                <Skeleton className="h-11 w-28 rounded-full" />
                <Skeleton className="h-11 w-24 rounded-full" />
              </span>
            </div>
          ))}
        </div>
        <div className="space-y-3">
          <Skeleton className="h-5 w-52" />
          <div className="space-y-2 rounded-card border border-line-soft bg-surface p-4">
            {Array.from({ length: 8 }, (_, index) => (
              <span key={index} className="block space-y-1">
                <Skeleton className="h-3 w-24" />
                <Skeleton className={index % 2 === 0 ? "h-9 w-full" : "h-6 w-full"} />
              </span>
            ))}
          </div>
        </div>
      </div>
    </Loading>
  );
}

/** The Results page under its title: the row of headline numbers, then cards of bars. */
export function ResultsSkeleton() {
  return (
    <Loading what="the results" className="space-y-5">
      <Skeleton className="-mt-3 h-4 w-96" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((index) => (
          <div
            key={index}
            className="min-h-[136px] rounded-card border border-line-soft bg-surface p-4"
          >
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="mt-2 h-8 w-20" />
          </div>
        ))}
      </div>
      {[2, 5, 3].map((bars, index) => (
        <div key={index} className={`${CARD} space-y-3`}>
          <Skeleton className="h-5 w-48" />
          {Array.from({ length: bars }, (_, bar) => (
            <Skeleton key={bar} className="h-3.5 w-full" />
          ))}
        </div>
      ))}
    </Loading>
  );
}

"use client";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div
      role="alert"
      className="rounded-lg border border-red-300 bg-red-50 p-5 text-sm text-red-900"
    >
      <h1 className="text-base font-semibold">This page could not be shown</h1>
      <p className="mt-1">Nothing was changed. {error.message}</p>
      <button
        type="button"
        onClick={reset}
        className="mt-3 rounded-md border border-red-400 bg-white px-3 py-1.5 font-medium"
      >
        Try again
      </button>
    </div>
  );
}

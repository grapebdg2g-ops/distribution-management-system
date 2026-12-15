"use client";
export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="mx-auto mt-16 max-w-md rounded-xl border border-red-200 bg-white p-6 text-center">
      <h1 className="text-lg font-semibold text-red-700">Something went wrong</h1>
      <p className="mt-1 text-sm text-zinc-600">The page could not be loaded. No data was changed.{error.digest && <> Reference: <code>{error.digest}</code></>}</p>
      <button onClick={reset} className="mt-4 rounded-lg bg-brand-700 px-4 py-2 text-sm font-medium text-white hover:bg-brand-800">Try again</button>
    </div>
  );
}

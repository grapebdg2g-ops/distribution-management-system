"use client";
import "./globals.css";

/** Shown only when the page frame itself fails. A plain link, so it works even when no script runs. */
export default function GlobalError() {
  return (
    <html lang="en">
      <body>
        <div className="mx-auto mt-16 max-w-md text-center">
          <h1 className="text-lg font-semibold">Something went wrong</h1>
          <p className="mt-1 text-sm text-zinc-500">The page could not be shown. Try again; if it happens again, tell your administrator.</p>
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a full reload is wanted here */}
          <a href="/" className="mt-4 inline-block text-sm font-medium text-brand-700 hover:underline">Back to dashboard</a>
        </div>
      </body>
    </html>
  );
}

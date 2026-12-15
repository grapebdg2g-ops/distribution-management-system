"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ApiError } from "@/lib/api-client";

/** Run an API call with busy/error state; refreshes server components on success. */
export function useSubmit() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [details, setDetails] = useState<Record<string, unknown> | null>(null);
  const run = async <T,>(fn: () => Promise<T>, onOk?: (r: T) => void) => {
    setBusy(true); setError(null); setFieldErrors({}); setDetails(null);
    try {
      const r = await fn();
      onOk?.(r);
      router.refresh();
      return r;
    } catch (e) {
      if (e instanceof ApiError) { setError(e.message); setFieldErrors(e.fieldErrors); setDetails(e.details); }
      else setError("Request failed. Check your connection and try again.");
      return undefined;
    } finally { setBusy(false); }
  };
  const reset = () => { setError(null); setFieldErrors({}); setDetails(null); };
  return { busy, error, fieldErrors, details, run, reset };
}

/** First error for a field path such as "items.0.qty". */
export const fe = (errs: Record<string, string[]>, key: string) => errs[key];

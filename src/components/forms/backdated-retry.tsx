"use client";
import { CalendarCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isoToDMY, todayISO } from "@/lib/dates";

/**
 * Shown after a stock document was refused as back-dated (BACKDATED_STOCK_REJECTED): the refusal is
 * already in the audit log, and the user may enter the document with today's date instead.
 */
export function BackdatedRetry({ details, onRetry, busy, action = "post" }: {
  details: Record<string, unknown> | null; onRetry: () => void; busy?: boolean; action?: "post" | "submit";
}) {
  if (details?.code !== "BACKDATED_STOCK_REJECTED") return null;
  const today = typeof details.today === "string" ? details.today : todayISO();
  return (
    <Button type="button" variant="outline" loading={busy} onClick={onRetry} data-testid="use-today-date">
      <CalendarCheck className="h-4 w-4" />Change the date to {isoToDMY(today)} and {action}
    </Button>
  );
}

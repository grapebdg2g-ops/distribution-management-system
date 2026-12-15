"use client";
import { useEffect, useId, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatDate, isValidISODate, maskDMY, parseDateInput, todayISO } from "@/lib/dates";

/**
 * Date field that always shows DD-MM-YYYY, whatever the browser's locale
 * (a native <input type="date"> follows the locale). The value it takes and
 * gives back is the wire format YYYY-MM-DD, or "" when empty, so it drops in
 * where a native date input was. onChange fires only with "" or a real date.
 */
export type DateInputProps = {
  value: string;
  onChange: (iso: string) => void;
  id?: string;
  min?: string;
  max?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  "aria-label"?: string;
  "aria-invalid"?: boolean;
};

const WEEKDAYS = ["Sa", "Su", "Mo", "Tu", "We", "Th", "Fr"]; // Bangladesh week starts on Saturday
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function shown(iso: string) {
  return isValidISODate(iso) ? formatDate(iso) : "";
}

export function DateInput({ value, onChange, id, min, max, disabled, required, className, ...aria }: DateInputProps) {
  const autoId = useId();
  const inputId = id ?? `date-${autoId}`;
  const [text, setText] = useState(() => shown(value));
  const [lastValue, setLastValue] = useState(value);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  // Follow the value when the parent changes it (e.g. the URL or a reset), but not while the
  // user's half-typed text already stands for it.
  if (value !== lastValue) {
    setLastValue(value);
    if (parseDateInput(text) !== value) setText(shown(value));
  }

  const typedISO = parseDateInput(text);
  const outOfRange = !!typedISO && ((!!min && typedISO < min) || (!!max && typedISO > max));
  const incomplete = text !== "" && !typedISO;

  function type(raw: string) {
    // Let a pasted ISO date through unmasked; otherwise keep digits in DD-MM-YYYY shape.
    const next = isValidISODate(raw.trim()) ? formatDate(raw.trim()) : maskDMY(raw);
    setText(next);
    if (next === "") { if (value !== "") onChange(""); return; }
    const iso = parseDateInput(next);
    if (iso && iso !== value) onChange(iso);
  }

  function pick(iso: string) {
    setText(formatDate(iso));
    if (iso !== value) onChange(iso);
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  return (
    <div ref={wrap} className={cn("relative", className)}
      onKeyDown={(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); } }}>
      <input
        id={inputId}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="DD-MM-YYYY"
        maxLength={10}
        value={text}
        disabled={disabled}
        required={required}
        aria-label={aria["aria-label"]}
        aria-invalid={aria["aria-invalid"] || incomplete || outOfRange || undefined}
        title={outOfRange ? `Allowed: ${min ? formatDate(min) : "…"} to ${max ? formatDate(max) : "…"}` : undefined}
        onChange={(e) => type(e.target.value)}
        // Leaving a half-typed date puts the last good value back, so what is shown is what is sent.
        onBlur={() => { if (incomplete) setText(shown(value)); }}
        className="block h-10 w-full rounded-lg border border-zinc-300 bg-white pl-3 pr-9 text-sm tabular-nums text-zinc-900 placeholder:text-zinc-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200 disabled:bg-zinc-100 disabled:text-zinc-500 aria-[invalid=true]:border-red-500"
      />
      <button type="button" disabled={disabled} onClick={() => setOpen((o) => !o)}
        aria-label={`Choose ${aria["aria-label"] ?? "date"} from calendar`} aria-expanded={open} aria-haspopup="dialog"
        className="absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-r-lg text-zinc-500 hover:text-brand-700 disabled:opacity-50">
        <CalendarDays className="h-4 w-4" aria-hidden />
      </button>
      {open && <Calendar selected={typedISO ?? (isValidISODate(value) ? value : "")} min={min} max={max} onPick={pick} />}
    </div>
  );
}

function Calendar({ selected, min, max, onPick }: { selected: string; min?: string; max?: string; onPick: (iso: string) => void }) {
  const start = selected || (max && todayISO() > max ? max : todayISO());
  const [ym, setYm] = useState({ y: +start.slice(0, 4), m: +start.slice(5, 7) });
  const today = todayISO();

  const first = new Date(Date.UTC(ym.y, ym.m - 1, 1));
  const lead = (first.getUTCDay() + 1) % 7; // Saturday-first column of the 1st
  const days = new Date(Date.UTC(ym.y, ym.m, 0)).getUTCDate();
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let d = 1; d <= days; d++) cells.push(`${ym.y}-${String(ym.m).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
  const move = (delta: number) => setYm(({ y, m }) => { const t = y * 12 + (m - 1) + delta; return { y: Math.floor(t / 12), m: (t % 12) + 1 }; });

  return (
    <div role="dialog" aria-label="Calendar" className="absolute left-0 top-11 z-50 w-72 rounded-lg border border-zinc-200 bg-white p-3 shadow-lg">
      <div className="mb-2 flex items-center justify-between">
        <button type="button" onClick={() => move(-1)} aria-label="Previous month" className="rounded p-1 hover:bg-zinc-100"><ChevronLeft className="h-4 w-4" /></button>
        <span className="text-sm font-medium text-zinc-800" aria-live="polite">{MONTHS[ym.m - 1]} {ym.y}</span>
        <button type="button" onClick={() => move(1)} aria-label="Next month" className="rounded p-1 hover:bg-zinc-100"><ChevronRight className="h-4 w-4" /></button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center text-xs">
        {WEEKDAYS.map((w) => <span key={w} className="py-1 font-medium text-zinc-500">{w}</span>)}
        {cells.map((iso, i) => {
          if (!iso) return <span key={`b${i}`} />;
          const off = (!!min && iso < min) || (!!max && iso > max);
          return (
            <button key={iso} type="button" disabled={off} onClick={() => onPick(iso)} aria-label={formatDate(iso)} aria-pressed={iso === selected}
              className={cn("rounded py-1.5 tabular-nums hover:bg-brand-50 disabled:cursor-not-allowed disabled:text-zinc-300 disabled:hover:bg-transparent",
                iso === today && "font-semibold text-brand-700", iso === selected && "bg-brand-700 text-white hover:bg-brand-700")}>
              {+iso.slice(8)}
            </button>
          );
        })}
      </div>
      <div className="mt-2 flex justify-end">
        <button type="button" disabled={(!!min && today < min) || (!!max && today > max)} onClick={() => onPick(today)}
          className="text-xs font-medium text-brand-700 hover:underline disabled:text-zinc-300">Today</button>
      </div>
    </div>
  );
}

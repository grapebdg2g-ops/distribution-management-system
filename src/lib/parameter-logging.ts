/**
 * P5-Q20: PostgreSQL must not write query parameters to its log, because the application's write key and personal data
 * travel as parameters. Both settings must be 0. The warnings name the setting, its value and the expected value only.
 */
export const PARAMETER_LOG_SETTINGS = ["log_parameter_max_length", "log_parameter_max_length_on_error"] as const;
export type ParameterLogValues = Partial<Record<(typeof PARAMETER_LOG_SETTINGS)[number], string | null>>;

/** `current_setting(name, true)` returns NULL instead of an error for a setting the server does not know. */
export const PARAMETER_LOG_SQL = `SELECT ${PARAMETER_LOG_SETTINGS.map((s) => `current_setting('${s}', true) AS "${s}"`).join(", ")}`;

/** One warning per setting that is not 0 or could not be read (never treated as safe). */
export function parameterLoggingWarnings(values: ParameterLogValues | null | undefined): string[] {
  return PARAMETER_LOG_SETTINGS.flatMap((name) => {
    const v = values?.[name]?.trim();
    if (v === "0") return [];
    if (!v || !/^-?\d+ ?[a-zA-Z]{0,2}$/.test(v)) return [`PostgreSQL setting ${name} could not be verified; it must be 0 in production (docs/DATABASE.md)`];
    return [`PostgreSQL setting ${name} is ${v}, expected 0: query parameters could be written to the server's log (docs/DATABASE.md)`];
  });
}

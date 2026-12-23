/**
 * An unexpected error as it may be written to the server's log. Prisma's validation error repeats the whole query with
 * its values (a password hash, a mobile number), whatever `errorFormat` is: only its first line, its last line (what was
 * wrong) and the stack are kept. Every other error is logged as it is.
 */
export function loggable(err: unknown): unknown {
  if (!(err instanceof Error) || err.name !== "PrismaClientValidationError") return err;
  const lines = err.message.split("\n").map((l) => l.trim()).filter(Boolean);
  // "Invalid value for argument `x`: … Provided "…"": the argument and the reason, never the value.
  const reason = (lines.at(-1) ?? "").replace(/(["'])(?:\\.|(?!\1).)*\1/g, "[value]").slice(0, 300);
  const frames = (err.stack ?? "").split("\n").filter((l) => /^\s+at /.test(l));
  return [`${err.name}: ${lines[0]?.replace(/ invocation.*$/, "") ?? ""}: ${reason}`, ...frames].join("\n");
}

/** Runs once when the web server starts (Next.js). */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  const { warnParameterLogging } = await import("@/server/parameter-logging");
  void warnParameterLogging("[server]"); // P5-Q20; the server does not wait for it
}

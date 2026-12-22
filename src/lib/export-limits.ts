/** OD-29 (22-12-2026): most rows a file or print page takes; more is refused with a message, never cut silently. */
export const EXPORT_LIMITS = { csv: 10_000, xlsx: 10_000, pdf: 2_000, print: 2_000 } as const;

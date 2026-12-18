/** Area name key (P5-Q3): trimmed, inner spaces collapsed, lower-case — the same rule as the database CHECK. */
export const areaNameKey = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Phase 5 Step 6 (docs/PHASE5_STEP6_PLAN.md S13): the legacy `employees.nid` and `employees.salary` columns are never
 * read by the application or the seed. Every Prisma client omits them from every query; the database refuses new
 * values, changes and clearing (migration 20261220000900). The columns and any existing values stay untouched.
 */
export const LEGACY_OMIT = { employee: { nid: true, salary: true } } as const;

/**
 * The rights of the application's database role (Phase 6 Step 1, OD-42). The owner role holds the tables and runs
 * migrations; the application's role only reads and writes rows. Run after every migration and restore: npm run db:grant.
 */
import type { RawQuery } from "./write-key";

/** The only tables the application deletes from: drafts, master data never used, role rights and short-lived rows. */
export const DELETE_TABLES = [
  "attachments", "brands", "chart_of_accounts", "commission_statement_events", "commission_statement_lines", "customer_product_prices",
  "employee_salary_structure_components", "idempotency_keys", "products", "product_categories", "purchases", "purchase_costs",
  "purchase_items", "purchase_returns", "rate_limits", "roles", "role_permissions", "salary_sheet_lines",
  "salary_sheet_line_components", "sales", "sale_items", "sales_orders", "sales_order_items", "sales_returns",
  "stock_adjustments", "stock_adjustment_items", "stock_counts", "suppliers", "units", "transactions", "voucher_lines",
];
/** Rows the application adds and never changes. */
export const APPEND_ONLY_TABLES = ["audit_logs", "journal_entry_lines", "login_history", "stock_movements"];
/** Prisma's migration history: read (for backups), never written by the application. */
export const READ_ONLY_TABLES = ["_prisma_migrations"];

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;
const literal = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Gives `role` exactly the application's rights. `query` must be the owner's connection, inside a transaction. */
export async function grantAppRole(query: RawQuery, role: string): Promise<void> {
  const [r] = (await query(`SELECT r.rolsuper, r.rolcreaterole, r.rolbypassrls, r.rolreplication, current_database() AS db, current_user AS me,
      pg_has_role(r.rolname, current_user, 'MEMBER') AS member,
      EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relowner = r.oid) AS owns
    FROM pg_roles r WHERE r.rolname = ${literal(role)}`)) as { rolsuper: boolean; rolcreaterole: boolean; rolbypassrls: boolean; rolreplication: boolean; db: string; me: string; member: boolean; owns: boolean }[];
  if (!r) throw new Error(`The role ${role} (DATABASE_URL) does not exist. Create it first, see README "Two database roles".`);
  if (r.me === role || r.owns) throw new Error(`DATABASE_URL still uses the role that owns the tables (${role}). Create a second role for the application and put the owner's connection in .env.owner, see README "Two database roles".`);
  if (r.rolsuper || r.rolcreaterole || r.rolbypassrls || r.rolreplication || r.member) throw new Error(`The application's role ${role} must be an ordinary role: no superuser, CREATEROLE, BYPASSRLS or REPLICATION, and not a member of the owner's role.`);

  const tables = ((await query(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public'`)) as { t: string }[]).map((x) => x.t);
  const missing = [...DELETE_TABLES, ...APPEND_ONLY_TABLES, ...READ_ONLY_TABLES].filter((t) => !tables.includes(t));
  if (missing.length) throw new Error(`Not in this database: ${missing.join(", ")}. Run the migrations first (npm run db:migrate).`);

  const app = ident(role);
  const list = (names: string[]) => names.map(ident).join(", ");
  const rows = tables.filter((t) => !READ_ONLY_TABLES.includes(t));
  for (const sql of [
    // PostgreSQL gives everyone temporary tables; nobody but the owner needs anything beyond a connection.
    `REVOKE CREATE, TEMPORARY ON DATABASE ${ident(r.db)} FROM PUBLIC, ${app}`,
    `REVOKE ALL ON SCHEMA public FROM PUBLIC, ${app}`,
    `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, ${app}`,
    `REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, ${app}`,
    `GRANT USAGE ON SCHEMA public TO ${app}`,
    `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${app}`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${app}`,
    `GRANT SELECT ON ${list(tables)} TO ${app}`,
    `GRANT INSERT ON ${list(rows)} TO ${app}`,
    `GRANT UPDATE ON ${list(rows.filter((t) => !APPEND_ONLY_TABLES.includes(t)))} TO ${app}`,
    `GRANT DELETE ON ${list(DELETE_TABLES)} TO ${app}`,
  ]) await query(sql);

  // REVOKE on a database one does not own only warns, so look at the result.
  const [left] = (await query(`SELECT has_database_privilege(${literal(role)}, current_database(), 'TEMP') OR has_database_privilege(${literal(role)}, current_database(), 'CREATE') AS "any"`)) as { any: boolean }[];
  if (left.any) throw new Error(`${role} can still create temporary tables: the owner's role does not own the database ${r.db}. As the PostgreSQL superuser: ALTER DATABASE ${ident(r.db)} OWNER TO ${ident(r.me)};`);
}

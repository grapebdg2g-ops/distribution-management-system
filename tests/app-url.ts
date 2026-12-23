/**
 * TEST_DATABASE_URL is the owner of the test database: it builds the schema and prepares damaged data on purpose.
 * The application under test uses a second, ordinary role on the same database, as in production (OD-42).
 */
export function appUrl(ownerUrl: string): string {
  const user = process.env.TEST_APP_USER;
  if (!user) throw new Error("TEST_APP_USER must be set: the application's role in the test databases (see .env.example)");
  const u = new URL(ownerUrl);
  u.username = encodeURIComponent(user);
  u.password = encodeURIComponent(process.env.TEST_APP_PASSWORD ?? "");
  return u.toString();
}

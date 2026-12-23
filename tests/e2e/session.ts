import { expect, type BrowserContext, type Page } from "@playwright/test";

type Cookies = Awaited<ReturnType<BrowserContext["cookies"]>>;

/**
 * Session cookies shared by the spec files (one worker runs them in order), so each user signs in once per run
 * and the per-IP login rate limit (30 per 15 minutes) stays as it is in production.
 */
const sessions = new Map<string, Cookies>();

/** Keep a session made outside signIn (a first sign-in that changed the temporary password). */
export function rememberSession(username: string, cookies: Cookies) {
  sessions.set(username, cookies);
}

export async function signIn(page: Page, who: { username: string; password: string }) {
  const ctx = page.context();
  await ctx.clearCookies(); // switch user within one test
  const saved = sessions.get(who.username);
  if (saved) {
    await ctx.addCookies(saved);
    await page.goto("/");
    await expect(page).not.toHaveURL(/\/login/);
    return;
  }
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(who.username);
  await page.locator("#password").fill(who.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
  sessions.set(who.username, await ctx.cookies());
}

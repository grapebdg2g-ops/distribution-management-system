import { defineConfig, devices } from "@playwright/test";
import { config } from "dotenv";

config({ quiet: true });
import { testWriteKey } from "./tests/test-write-key";
import { appUrl } from "./tests/app-url";

const E2E_DB = process.env.E2E_DATABASE_URL ?? (process.env.TEST_DATABASE_URL ?? "").replace(/dms_test(\b|$)/, "dms_e2e");
const PORT = 3100;

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: `http://localhost:${PORT}`, trace: "off", screenshot: "only-on-failure" },
  projects: [{
    name: "chromium",
    use: {
      ...devices["Desktop Chrome"],
      viewport: { width: 1440, height: 900 },
      // Optional: use a pre-installed Chromium instead of `npx playwright install`.
      // A UTF-8 locale, as on every office computer: without one Chromium names a Bengali download "download".
      launchOptions: { env: { ...process.env, LC_ALL: "C.UTF-8" } as Record<string, string>, ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}) },
    },
  }],
  webServer: {
    // Rebuild the e2e database first (Playwright starts webServer before globalSetup).
    command: `npx tsx tests/e2e/prepare-db.ts && npx next start -p ${PORT}`,
    url: `http://localhost:${PORT}/api/v1/health`,
    reuseExistingServer: false,
    // In CI show the app's own output, so a server-side failure is visible in the job log.
    stdout: process.env.CI ? "pipe" : "ignore",
    timeout: 120_000,
    env: { E2E_DATABASE_URL: E2E_DB, DATABASE_URL: appUrl(E2E_DB), APP_URL: `http://localhost:${PORT}`, UPLOAD_DIR: "./storage/e2e-uploads", BACKUP_DIR: "./storage/e2e-backups", NEXT_TELEMETRY_DISABLED: "1", DMS_DB_WRITE_KEY: testWriteKey(E2E_DB),
      // A host that can never resolve (.invalid): e-mail counts as configured, so it is queued. The web server never sends.
      SMS_DRIVER: "log", SMTP_HOST: "smtp.e2e.invalid", SMTP_PORT: "587", SMTP_SECURE: "false", SMTP_FROM: "no-reply@e2e.invalid", SMTP_USER: "", SMTP_PASSWORD: "" },
  },
});

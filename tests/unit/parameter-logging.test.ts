import { describe, expect, it } from "vitest";
import { PARAMETER_LOG_SETTINGS, parameterLoggingWarnings } from "@/lib/parameter-logging";
import { storedSecrets } from "../../scripts/verify-ledgers";

const [ALL, ON_ERROR] = PARAMETER_LOG_SETTINGS;

describe("parameter-logging warning (P5-Q20)", () => {
  it("says nothing when both settings are 0", () => {
    expect(parameterLoggingWarnings({ [ALL]: "0", [ON_ERROR]: "0" })).toEqual([]);
  });

  it.each([[ALL, ON_ERROR], [ON_ERROR, ALL]])("%s alone: one warning naming only that setting and its value", (bad, good) => {
    for (const v of ["-1", "1kB", "512B", "100"]) {
      const w = parameterLoggingWarnings({ [bad]: v, [good]: "0" });
      expect(w).toHaveLength(1);
      expect(w[0]).toContain(`setting ${bad} is ${v}, expected 0`);
      expect(w[0]).not.toContain(`${good} `);
    }
  });

  it.each([[ALL, ON_ERROR], [ON_ERROR, ALL]])("%s unreadable: a warning, never treated as safe", (bad, good) => {
    for (const v of [null, undefined, ""]) {
      const w = parameterLoggingWarnings({ [bad]: v, [good]: "0" });
      expect(w).toHaveLength(1);
      expect(w[0]).toContain(`setting ${bad} could not be verified`);
    }
  });

  it("warns for both when nothing could be read, and never repeats an unexpected value", () => {
    expect(parameterLoggingWarnings(null)).toHaveLength(2);
    const w = parameterLoggingWarnings({ [ALL]: "secret-looking text", [ON_ERROR]: "0" });
    expect(w).toHaveLength(1);
    expect(w[0]).not.toContain("secret-looking");
  });
});

describe("db:verify: secrets looked for in stored messages", () => {
  it("takes passwords and keys of 8 characters or more; not hosts or user names", () => {
    expect(storedSecrets({
      DATABASE_URL: "postgresql://dms:p%40ss-word-1@localhost:5432/x", TEST_DATABASE_URL: "not a url", SMTP_PASSWORD: "Smtp-Pass-Test-91",
      SMTP_USER: "sales@example.invalid", SMTP_HOST: "smtp.example.invalid", DMS_DB_WRITE_KEY: "short",
    })).toEqual(["Smtp-Pass-Test-91", "p@ss-word-1"]);
  });
});

import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Ledger tables may only be written by the posting engine.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/server/posting/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "MemberExpression[object.property.name=/^(journalEntry|journalLine|stockMovement|inventory|documentSequence)$/][property.name=/^(create|createMany|update|updateMany|upsert|delete|deleteMany)$/]",
          message: "Ledger tables are written only by src/server/posting.",
        },
      ],
    },
  },
  {
    // UI code must never import server internals or Prisma.
    files: ["src/components/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", { patterns: ["@/server/*", "@/generated/*"] }],
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "src/generated/**", "coverage/**", "playwright-report/**"]),
]);

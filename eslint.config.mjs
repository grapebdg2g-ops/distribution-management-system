import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // A leading underscore marks a value deliberately discarded (e.g. omitted by destructuring).
    rules: {
      "@typescript-eslint/no-unused-vars": ["warn", { varsIgnorePattern: "^_", argsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_" }],
    },
  },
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
  {
    // decimal.js treats 0 as positive (and -0 as negative): compare with gt(0)/lt(0) instead.
    files: ["src/**/*.{ts,tsx}", "scripts/**/*.ts", "tests/**/*.ts", "prisma/**/*.ts"],
    rules: {
      "no-restricted-properties": ["error",
        { property: "isPositive", message: "decimal.js isPositive() is true for 0 — use .gt(0)." },
        { property: "isNegative", message: "decimal.js isNegative() is true for -0 — use .lt(0)." },
        { property: "isPos", message: "Use .gt(0)." },
        { property: "isNeg", message: "Use .lt(0)." },
      ],
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "src/generated/**", "coverage/**", "playwright-report/**"]),
]);

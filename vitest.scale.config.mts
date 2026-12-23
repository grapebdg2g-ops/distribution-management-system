import { mergeConfig } from "vitest/config";
import base from "./vitest.config.mts";

/** Large synthetic database (docs/PHASE5_STEP8_PLAN.md §14): `npm run test:scale`. Not part of `npm test`: it takes several minutes. */
const config = mergeConfig(base, { test: { testTimeout: 300_000, hookTimeout: 3_600_000, reporters: ["default"], silent: false } });
config.test!.include = ["tests/scale/**/*.test.ts"];
config.test!.globalSetup = ["tests/scale/global-setup.ts"];
export default config;

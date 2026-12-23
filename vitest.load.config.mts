import { mergeConfig } from "vitest/config";
import base from "./vitest.config.mts";

/** 20 users at once (docs/PHASE6_PLAN.md §7, OD-47): `npm run test:load`, after `npm run build` and `npm run test:scale`, on the database the latter built. */
const config = mergeConfig(base, { test: { testTimeout: 600_000, hookTimeout: 900_000, reporters: ["default"], silent: false } });
config.test!.include = ["tests/scale/users.load.ts"];
config.test!.globalSetup = [];
export default config;

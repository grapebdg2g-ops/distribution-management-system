import { defineConfig } from "prisma/config";
import { ownerUrl } from "./scripts/owner-env.mjs";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed/index.ts",
  },
  datasource: {
    url: ownerUrl(),
  },
});

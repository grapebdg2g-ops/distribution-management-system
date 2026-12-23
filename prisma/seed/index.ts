import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../src/generated/prisma/client";
import { LEGACY_OMIT } from "../../src/lib/legacy-omit";
import { runSeed } from "./run";
import { registerWriteKey } from "./write-key";
import { ownerUrl } from "../../scripts/owner-env.mjs";

function dmyToISO(dmy: string) {
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(dmy.trim());
  if (!m) throw new Error(`SEED_FY_START must be DD-MM-YYYY, got "${dmy}"`);
  return `${m[3]}-${m[2]}-${m[1]}`;
}

async function main() {
  const url = ownerUrl();
  if (!url) throw new Error("DATABASE_URL is not set");
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!password) throw new Error("SEED_ADMIN_PASSWORD is not set");
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }), omit: LEGACY_OMIT });
  try {
    // The application's write key (approval requests and audit entries need it; see write-key.ts).
    const key = await registerWriteKey((sql) => prisma.$queryRawUnsafe(sql));
    console.log(`  ✓ database write key ${key}`);
    await runSeed(prisma, {
      adminUsername: process.env.SEED_ADMIN_USERNAME ?? "superadmin",
      adminPassword: password,
      adminFullName: process.env.SEED_ADMIN_FULLNAME ?? "Super Administrator",
      adminEmail: process.env.SEED_ADMIN_EMAIL,
      companyName: process.env.SEED_COMPANY_NAME ?? "My Distribution Company",
      fyStartISO: dmyToISO(process.env.SEED_FY_START ?? "01-07-2026"),
      log: (m) => console.log(`  ✓ ${m}`),
    });
    console.log("Seed complete.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

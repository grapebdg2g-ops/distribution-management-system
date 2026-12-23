// Runs before every test file (before application modules are imported).
import { config } from "dotenv";
import { testWriteKey } from "./test-write-key";
import { appUrl } from "./app-url";
config({ quiet: true });
if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL must be set for tests");
if (process.env.TEST_DATABASE_URL === process.env.DATABASE_URL) throw new Error("TEST_DATABASE_URL must differ from DATABASE_URL");
process.env.DATABASE_OWNER_URL = process.env.TEST_DATABASE_URL;
process.env.DATABASE_URL = appUrl(process.env.TEST_DATABASE_URL);
process.env.DMS_DB_WRITE_KEY = testWriteKey();
process.env.UPLOAD_DIR = "./storage/test-uploads";
process.env.BACKUP_DIR = "./storage/test-backups";

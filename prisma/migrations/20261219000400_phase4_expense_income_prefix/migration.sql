-- Phase 4 (owner decision D11): expenses are numbered EX-, other income IN-.
-- Sequences created earlier with the old default prefixes (EXP-, INC-) are renamed only while they
-- have never issued a number (no expense or income was ever posted before Phase 4), so no issued
-- number changes. A prefix an admin already changed is left as it is.
UPDATE "document_sequences" SET "prefix" = 'EX-' || substring("prefix" FROM 5)
 WHERE "docType" = 'EXPENSE' AND "prefix" LIKE 'EXP-%' AND "nextNumber" = 1;
UPDATE "document_sequences" SET "prefix" = 'IN-' || substring("prefix" FROM 5)
 WHERE "docType" = 'INCOME' AND "prefix" LIKE 'INC-%' AND "nextNumber" = 1;

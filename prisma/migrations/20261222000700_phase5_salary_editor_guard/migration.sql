-- Phase 5 Step 10c (OD-40): the list of a salary draft's editors (S7) is written only by the application.
-- Until now the guard refused changes and deletes, but plain SQL could add a name: it could stop a person from
-- approving a sheet, or make db:verify report a posted sheet for good. Never the opposite: a name on the list
-- gives no right. The application writes the list in transactions that carry its write key, as the acting user
-- and while the sheet is a draft; anything else is now refused. No row and no other rule changes.

CREATE OR REPLACE FUNCTION dms_guard_salary_sheet_editor() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: salary sheet editors are never removed' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND ((to_jsonb(NEW) - 'lastEditAt') IS DISTINCT FROM (to_jsonb(OLD) - 'lastEditAt')) THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a salary sheet editor record never changes' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT dms_app_attested() THEN
    RAISE EXCEPTION 'DMS_APP_ONLY: salary sheet editors are recorded only by the application' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."userId" IS DISTINCT FROM dms_salary_actor()
     OR NOT EXISTS (SELECT 1 FROM "salary_sheets" WHERE "id" = NEW."sheetId" AND "status" = 'DRAFT') THEN
    RAISE EXCEPTION 'DMS_SALARY_INVALID: only the acting user is recorded as an editor, and only on a draft' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER "salary_sheet_editors_guard" ON "salary_sheet_editors";
CREATE TRIGGER "salary_sheet_editors_guard" BEFORE INSERT OR UPDATE OR DELETE ON "salary_sheet_editors"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_salary_sheet_editor();

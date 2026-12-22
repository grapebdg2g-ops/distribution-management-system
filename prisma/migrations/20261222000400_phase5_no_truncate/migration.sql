-- Phase 5 Step 9 (OD-35): TRUNCATE is refused on the six protected tables of Steps 3 and 3R that still allowed it.
-- Their row triggers already refuse UPDATE and DELETE of a record, but TRUNCATE empties a table without firing them
-- (see 20261219000900_phase4_no_truncate, which created the function). No data and no other rule changes.

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'field_collections', 'sr_deposits', 'sr_write_offs', 'commission_offsets', 'sr_adjustment_reversals', 'customer_rep_assignments'
  ] LOOP
    EXECUTE format('CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate()', t);
  END LOOP;
END $$;

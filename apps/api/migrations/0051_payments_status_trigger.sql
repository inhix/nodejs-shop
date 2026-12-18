-- A payment's status changes only as ADR 0019 allows, even for a write that skips the code: a
-- script, a manual fix, a bug. The list below is PAYMENT_STATUS_TRANSITIONS from
-- src/payments/payment-status-rules.ts as `from:to`; writing the same status again is always
-- allowed. payment-status-rules.int.spec.ts tries every pair against that table and checks this
-- list matches it, so the two cannot drift.
--
-- Only the status is checked, so other columns written with it (`excess_reason`, `settled_at`,
-- `failure_reason`), in the same UPDATE or a later one, change nothing here. A new row may
-- start at any status: test fixtures insert finished payments; the code inserts `created`.
--
-- AFTER, not BEFORE: the table's CHECKs run first and keep reporting their own names.
CREATE FUNCTION "payments_check_status_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF NEW.status = OLD.status THEN
		RETURN NULL;
	ELSIF OLD.status || ':' || NEW.status IN (
		'created:processing',
		'created:succeeded',
		'created:failed',
		'created:expired',
		'processing:succeeded',
		'processing:failed',
		'processing:expired',
		'failed:succeeded',
		'expired:succeeded'
	) THEN
		RETURN NULL;
	END IF;
	RAISE EXCEPTION 'payment % cannot change from % to %', NEW.id, OLD.status, NEW.status
		USING ERRCODE = 'check_violation', CONSTRAINT = 'payments_status_change';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "payments_status_change"
	AFTER UPDATE OF "status" ON "payments"
	FOR EACH ROW EXECUTE FUNCTION "payments_check_status_change"();

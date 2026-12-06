-- Order statuses change only as the state machine allows (#113, D4; ADR 0011), even for a write
-- that skips it: a script, a manual fix, a bug. The list below is TRANSITIONS from
-- src/orders/order-state-machine.ts as `old method:new method:from:to`; the only change of
-- payment method is switching a card order to COD. orders-status-rules.int.spec.ts tries every
-- combination against TRANSITIONS, so the two cannot drift. A new order starts at its
-- method's initial status.
--
-- AFTER, not BEFORE: the table's CHECKs run first and keep reporting their own names.
CREATE FUNCTION "orders_check_status_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF NEW.payment_method || ':' || NEW.status IN ('card:pending_payment', 'cod:confirmed') THEN
			RETURN NULL;
		END IF;
	ELSIF NEW.status = OLD.status AND NEW.payment_method = OLD.payment_method THEN
		RETURN NULL;
	ELSIF OLD.payment_method || ':' || NEW.payment_method || ':' || OLD.status || ':' || NEW.status IN (
		'card:card:pending_payment:paid',
		'card:cod:pending_payment:confirmed',
		'card:card:paid:fulfilling',
		'cod:cod:confirmed:fulfilling',
		'card:card:fulfilling:shipped',
		'cod:cod:fulfilling:shipped',
		'card:card:shipped:delivered',
		'cod:cod:shipped:delivered',
		'card:card:delivered:completed',
		'cod:cod:delivered:completed',
		'card:card:pending_payment:cancelled',
		'cod:cod:confirmed:cancelled',
		'cod:cod:fulfilling:cancelled',
		'cod:cod:shipped:returned',
		'card:card:paid:refund_pending',
		'card:card:fulfilling:refund_pending',
		'card:card:shipped:refund_pending',
		'card:card:delivered:refund_pending',
		'cod:cod:delivered:refund_pending',
		'card:card:refund_pending:refunded',
		'cod:cod:refund_pending:refunded'
	) THEN
		RETURN NULL;
	END IF;
	RAISE EXCEPTION 'order % cannot change from % % to % %', NEW.id,
			CASE WHEN TG_OP = 'INSERT' THEN '(new)' ELSE OLD.payment_method END,
			CASE WHEN TG_OP = 'INSERT' THEN '' ELSE OLD.status END,
			NEW.payment_method, NEW.status
		USING ERRCODE = 'check_violation', CONSTRAINT = 'orders_status_change';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "orders_status_change"
	AFTER INSERT OR UPDATE OF "status", "payment_method" ON "orders"
	FOR EACH ROW EXECUTE FUNCTION "orders_check_status_change"();
--> statement-breakpoint
-- The status history is append-only, like the audit log: it is what makes the lifecycle
-- auditable (ADR 0011).
CREATE FUNCTION "order_status_history_reject_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'order_status_history is append-only: % is not allowed', TG_OP
		USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "order_status_history_append_only"
	BEFORE UPDATE OR DELETE ON "order_status_history"
	FOR EACH ROW EXECUTE FUNCTION "order_status_history_reject_change"();
--> statement-breakpoint
CREATE TRIGGER "order_status_history_no_truncate"
	BEFORE TRUNCATE ON "order_status_history"
	FOR EACH STATEMENT EXECUTE FUNCTION "order_status_history_reject_change"();

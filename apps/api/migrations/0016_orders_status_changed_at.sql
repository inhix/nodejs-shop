-- status_changed_at follows status (#137). The completion job finds orders delivered 14+ days
-- ago by this column; if a status write forgot to set it, an order would keep an older time and
-- be completed at delivery, ending the customer's return period. So the database sets it, from
-- its own clock like updated_at, whenever the status actually changes, whatever the write says.
-- Writes that leave the status alone leave it alone too, so a manual fix can still set it.
CREATE FUNCTION "orders_set_status_changed_at"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	NEW.status_changed_at := now();
	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "orders_status_changed_at"
	BEFORE UPDATE OF "status" ON "orders"
	FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
	EXECUTE FUNCTION "orders_set_status_changed_at"();

ALTER TABLE gifts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE gifts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Same tenant rule as donors and campaigns (nullif: a pooled connection keeps app.org_id as '' after a transaction).
CREATE POLICY tenant_isolation ON gifts
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- The thank-you page polls "did my gift go through?" before any organisation is known (SDS 6.4).
-- Opening the whole table to the public would leak amounts, so this function answers ONE question:
-- the status text of ONE gift, for someone who holds its (unguessable) id. It runs with the owner's
-- rights, so it is the only way around row-level security, and it returns nothing else.
CREATE FUNCTION public_gift_status(p_id uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT status FROM gifts WHERE id = p_id $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public_gift_status(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public_gift_status(uuid) TO syn_app;

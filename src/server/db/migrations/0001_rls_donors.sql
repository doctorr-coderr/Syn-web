ALTER TABLE donors ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE donors FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- nullif: after a transaction ends, a pooled connection keeps app.org_id as an
-- empty string (not NULL). Casting '' to uuid would raise an error, so map it to NULL.
CREATE POLICY tenant_isolation ON donors
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);

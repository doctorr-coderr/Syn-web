ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE campaigns FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Same tenant rule as donors (nullif: a pooled connection keeps app.org_id as '' after a transaction).
CREATE POLICY tenant_isolation ON campaigns
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- The public page runs before any organisation is known, so anyone may READ published rows.
-- Policies combine with "or", so inside withTenant(A) a plain select also returns other
-- organisations' published campaigns: every staff query MUST also filter by organization_id.
CREATE POLICY public_read_published ON campaigns FOR SELECT USING (status = 'published');

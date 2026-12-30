-- Phase 7: row-level security for the new tables, plus a few NARROW lookups for the two cases where the caller
-- has no organisation yet (an API key arriving with a Bearer header, a request arriving on a custom domain).
-- Each function runs with the owner's rights and returns only what that one case needs.
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON subscriptions
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE api_keys FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON api_keys
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE custom_domains ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE custom_domains FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON custom_domains
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- An API key arrives as a Bearer header: find it by the hash of the key. Returns nothing else about the key.
CREATE FUNCTION api_key_lookup(p_hash text) RETURNS TABLE (id uuid, organization_id uuid, scopes text[], revoked_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT k.id, k.organization_id, k.scopes, k.revoked_at FROM api_keys k WHERE k.key_hash = p_hash $$;
--> statement-breakpoint
-- Records that a key was used, at most once a minute.
CREATE FUNCTION api_key_touch(p_id uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ UPDATE api_keys SET last_used_at = now() WHERE id = p_id AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute') $$;
--> statement-breakpoint
-- Is this host a verified custom domain? (Unverified hosts are never served.)
CREATE FUNCTION domain_is_verified(p_host text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT EXISTS (SELECT 1 FROM custom_domains WHERE hostname = lower(p_host) AND verified_at IS NOT NULL) $$;
--> statement-breakpoint
-- On a verified custom domain: the slug of the organisation's newest published campaign (shown at "/"), or null.
CREATE FUNCTION domain_default_slug(p_host text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT c.slug FROM custom_domains d JOIN campaigns c ON c.organization_id = d.organization_id
        WHERE d.hostname = lower(p_host) AND d.verified_at IS NOT NULL AND c.status = 'published'
        ORDER BY c.published_at DESC NULLS LAST, c.created_at DESC LIMIT 1 $$;
--> statement-breakpoint
-- May this verified custom domain show this campaign? Only the organisation's own published campaigns.
CREATE FUNCTION domain_serves_slug(p_host text, p_slug text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT EXISTS (SELECT 1 FROM custom_domains d JOIN campaigns c ON c.organization_id = d.organization_id
        WHERE d.hostname = lower(p_host) AND d.verified_at IS NOT NULL AND c.slug = p_slug AND c.status = 'published') $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION api_key_lookup(text), api_key_touch(uuid), domain_is_verified(text), domain_default_slug(text), domain_serves_slug(text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION api_key_lookup(text), api_key_touch(uuid), domain_is_verified(text), domain_default_slug(text), domain_serves_slug(text, text) TO syn_app;

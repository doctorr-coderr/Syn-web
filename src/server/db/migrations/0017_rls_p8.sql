-- Phase 8: row-level security for the messaging and events tables, and four NARROW lookups for the public cases
-- where nobody is signed in and no organisation is known yet (an unsubscribe link, an event page, a ticket).
-- Each function runs with the owner's rights and returns only what that one case needs.
--> statement-breakpoint
ALTER TABLE message_templates ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE message_templates FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON message_templates
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE message_batches ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE message_batches FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON message_batches
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE message_recipients ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE message_recipients FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON message_recipients
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE unsubscribe_tokens ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE unsubscribe_tokens FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON unsubscribe_tokens
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON events
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE event_registrations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE event_registrations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON event_registrations
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- The unsubscribe confirm page: which organisation is asking, and is this donor already unsubscribed? Nothing else.
CREATE FUNCTION unsubscribe_lookup(p_hash text) RETURNS TABLE (organization_name text, already_unsubscribed boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT o.name, (NOT d.consent_email) FROM unsubscribe_tokens t
        JOIN donors d ON d.id = t.donor_id JOIN organizations o ON o.id = t.organization_id
        WHERE t.token_hash = p_hash $$;
--> statement-breakpoint
-- The unsubscribe button: turns email consent off for the donor behind the token, marks the token used and writes the
-- audit entry, all in one statement block. Safe to repeat: the second call changes nothing and reports changed = false.
CREATE FUNCTION unsubscribe_apply(p_hash text) RETURNS TABLE (organization_id uuid, donor_id uuid, changed boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE v_org uuid; v_donor uuid; v_rows integer;
  BEGIN
    SELECT t.organization_id, t.donor_id INTO v_org, v_donor FROM unsubscribe_tokens t WHERE t.token_hash = p_hash;
    IF v_org IS NULL THEN RETURN; END IF;
    UPDATE donors SET consent_email = false, updated_at = now() WHERE id = v_donor AND organization_id = v_org AND consent_email = true;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    UPDATE unsubscribe_tokens SET used_at = coalesce(used_at, now()) WHERE token_hash = p_hash;
    IF v_rows > 0 THEN
      INSERT INTO audit_log (organization_id, actor_user_id, action, entity_type, entity_id, before, after)
      VALUES (v_org, NULL, 'donor.unsubscribed', 'donor', v_donor, '{"consentEmail": true}'::jsonb, '{"consentEmail": false}'::jsonb);
    END IF;
    RETURN QUERY SELECT v_org, v_donor, v_rows > 0;
  END $$;
--> statement-breakpoint
-- The public event page /e/<slug>: a PUBLISHED event only, with the seats already taken.
CREATE FUNCTION event_public_by_slug(p_slug text)
  RETURNS TABLE (id uuid, organization_id uuid, organization_name text, slug text, title text, description text, starts_at timestamptz, location text, capacity integer, seats_taken integer)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT e.id, e.organization_id, o.name, e.slug, e.title, e.description, e.starts_at, e.location, e.capacity,
               coalesce((SELECT sum(r.guests)::integer FROM event_registrations r WHERE r.event_id = e.id AND r.status = 'registered'), 0)
        FROM events e JOIN organizations o ON o.id = e.organization_id
        WHERE e.slug = p_slug AND e.status = 'published' $$;
--> statement-breakpoint
-- A guest's ticket page: find the registration by the hash of the ticket token.
CREATE FUNCTION ticket_lookup(p_hash text)
  RETURNS TABLE (registration_id uuid, organization_id uuid, event_id uuid, name text, guests integer, status text, checked_in_at timestamptz,
                 event_title text, event_starts_at timestamptz, event_location text, event_status text, organization_name text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT r.id, r.organization_id, r.event_id, r.name, r.guests, r.status, r.checked_in_at, e.title, e.starts_at, e.location, e.status, o.name
        FROM event_registrations r JOIN events e ON e.id = r.event_id JOIN organizations o ON o.id = r.organization_id
        WHERE r.ticket_token_hash = p_hash $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION unsubscribe_lookup(text), unsubscribe_apply(text), event_public_by_slug(text), ticket_lookup(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION unsubscribe_lookup(text), unsubscribe_apply(text), event_public_by_slug(text), ticket_lookup(text) TO syn_app;

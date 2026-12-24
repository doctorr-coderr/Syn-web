CREATE TABLE "gifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"donor_id" uuid,
	"campaign_id" uuid,
	"amount_cents" integer NOT NULL,
	"currency" text DEFAULT 'usd' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"source" text NOT NULL,
	"method" text,
	"received_on" date,
	"note" text,
	"cover_fees" boolean DEFAULT false NOT NULL,
	"charge_cents" integer,
	"fee_platform_cents" integer DEFAULT 0 NOT NULL,
	"fee_processing_cents" integer DEFAULT 0 NOT NULL,
	"fee_processing_final" boolean DEFAULT false NOT NULL,
	"stripe_checkout_session" text,
	"stripe_payment_intent" text,
	"stripe_invoice" text,
	"paid_at" timestamp with time zone,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gifts_stripe_checkout_session_unique" UNIQUE("stripe_checkout_session"),
	CONSTRAINT "gifts_stripe_payment_intent_unique" UNIQUE("stripe_payment_intent"),
	CONSTRAINT "gifts_stripe_invoice_unique" UNIQUE("stripe_invoice"),
	CONSTRAINT "gifts_amount_positive" CHECK ("gifts"."amount_cents" > 0),
	CONSTRAINT "gifts_fees_not_negative" CHECK ("gifts"."fee_platform_cents" >= 0 and "gifts"."fee_processing_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stripe_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" text NOT NULL,
	"type" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"note" text,
	CONSTRAINT "stripe_events_event_id_unique" UNIQUE("event_id")
);
--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "stripe_account_id" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "stripe_charges_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "gifts" ADD CONSTRAINT "gifts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gifts" ADD CONSTRAINT "gifts_donor_id_donors_id_fk" FOREIGN KEY ("donor_id") REFERENCES "public"."donors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gifts" ADD CONSTRAINT "gifts_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gifts_org_created_idx" ON "gifts" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "gifts_org_donor_idx" ON "gifts" USING btree ("organization_id","donor_id");--> statement-breakpoint
CREATE INDEX "gifts_org_campaign_idx" ON "gifts" USING btree ("organization_id","campaign_id");--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_stripe_account_id_unique" UNIQUE("stripe_account_id");
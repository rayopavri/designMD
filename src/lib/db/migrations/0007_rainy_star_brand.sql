CREATE TABLE "bundle_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bundle_id" uuid NOT NULL,
	"user_id" uuid,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_bundle_event_kind" CHECK ("bundle_events"."kind" IN ('download','copy','export'))
);
--> statement-breakpoint
ALTER TABLE "bundle_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bundle_events" ADD CONSTRAINT "bundle_events_bundle_id_bundles_id_fk" FOREIGN KEY ("bundle_id") REFERENCES "public"."bundles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bundle_events" ADD CONSTRAINT "bundle_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_bundle_events_bundle" ON "bundle_events" USING btree ("bundle_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_bundle_events_created" ON "bundle_events" USING btree ("created_at");
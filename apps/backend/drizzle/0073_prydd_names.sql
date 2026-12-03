CREATE TABLE "prydd_names" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"owner_address" text NOT NULL,
	"status" text NOT NULL,
	"claim_signature" text,
	"release_signature" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	CONSTRAINT "prydd_names_status_check" CHECK ("prydd_names"."status" IN ('claiming', 'active', 'released')),
	CONSTRAINT "prydd_names_released_at_check" CHECK (("prydd_names"."status" = 'released') = ("prydd_names"."released_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "prydd_names" ADD CONSTRAINT "prydd_names_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "prydd_names_live_name_key" ON "prydd_names" USING btree ("name") WHERE "prydd_names"."status" <> 'released';--> statement-breakpoint
CREATE UNIQUE INDEX "prydd_names_live_user_key" ON "prydd_names" USING btree ("user_id") WHERE "prydd_names"."status" <> 'released';--> statement-breakpoint
CREATE INDEX "prydd_names_released_idx" ON "prydd_names" USING btree ("name","released_at");
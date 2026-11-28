-- fiat_naira_ledger exactly as drizzle-kit generates it from schema.ts. The
-- integration tests build the table from this file until the migration
-- exists; then delete it and point them at the migration instead.
CREATE TABLE "fiat_naira_ledger" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"provider" text NOT NULL,
	"environment" text NOT NULL,
	"kind" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"evidence_reference" text NOT NULL,
	"provider_reference" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiat_naira_ledger_environment_check" CHECK ("fiat_naira_ledger"."environment" IN ('sandbox', 'production')),
	CONSTRAINT "fiat_naira_ledger_amount_check" CHECK ("fiat_naira_ledger"."amount_minor" <> 0),
	CONSTRAINT "fiat_naira_ledger_deposit_check" CHECK ("fiat_naira_ledger"."kind" <> 'deposit' OR "fiat_naira_ledger"."amount_minor" > 0)
);
--> statement-breakpoint
ALTER TABLE "fiat_naira_ledger" ADD CONSTRAINT "fiat_naira_ledger_account_id_fiat_bank_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."fiat_bank_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiat_naira_ledger" ADD CONSTRAINT "fiat_naira_ledger_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fiat_naira_ledger_evidence_key" ON "fiat_naira_ledger" USING btree ("provider","environment","kind","evidence_reference");--> statement-breakpoint
CREATE INDEX "fiat_naira_ledger_account_idx" ON "fiat_naira_ledger" USING btree ("account_id","occurred_at");

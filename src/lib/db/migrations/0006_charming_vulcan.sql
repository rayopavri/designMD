ALTER TABLE "users" DROP CONSTRAINT "chk_auth_provider";--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "chk_auth_provider" CHECK ("users"."auth_provider" IN ('google','github','email'));
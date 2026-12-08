-- Role-based separation (8 Dec 2026): healthcare centres and pharmacies get
-- their own PROVIDER role, linked to one accredited facility.
--
-- Additive only: a new enum value and a nullable column. No existing row is
-- changed, nothing is dropped. `prisma db push` applies the same change.

ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'PROVIDER';

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "providerFacility" TEXT;

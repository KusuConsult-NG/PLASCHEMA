-- High-scale indexed PLASCHEMA Enrollee Registry (10 Dec 2026).
-- Additive only: creates enrollee_records table + B-tree indexes for < 10 ms
-- lookup across 330k+ enrollees by Enrollment ID, phone, NIN, scheme, LGA, facility.

CREATE TABLE IF NOT EXISTS "enrollee_records" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "externalKey" TEXT NOT NULL,
  "enrollmentId" TEXT,
  "scheme" TEXT NOT NULL,
  "entityType" TEXT,
  "category" TEXT,
  "sectorName" TEXT,
  "subSectorName" TEXT,
  "title" TEXT,
  "fullName" TEXT NOT NULL,
  "gender" TEXT,
  "maritalStatus" TEXT,
  "dateOfBirth" TEXT,
  "phoneNumber" TEXT,
  "nin" TEXT,
  "bloodGroup" TEXT,
  "genotype" TEXT,
  "address" TEXT,
  "ward" TEXT,
  "lga" TEXT,
  "facilityName" TEXT,
  "hmo" TEXT NOT NULL DEFAULT 'PLASCHEMA',
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "rawStatus" TEXT,
  "enrolledAt" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "enrollee_records_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "enrollee_records_organizationId_fkey" FOREIGN KEY ("organizationId")
    REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "enrollee_records_organizationId_externalKey_key"
  ON "enrollee_records"("organizationId", "externalKey");
CREATE INDEX IF NOT EXISTS "enrollee_records_organizationId_enrollmentId_idx"
  ON "enrollee_records"("organizationId", "enrollmentId");
CREATE INDEX IF NOT EXISTS "enrollee_records_organizationId_phoneNumber_idx"
  ON "enrollee_records"("organizationId", "phoneNumber");
CREATE INDEX IF NOT EXISTS "enrollee_records_organizationId_nin_idx"
  ON "enrollee_records"("organizationId", "nin");
CREATE INDEX IF NOT EXISTS "enrollee_records_organizationId_scheme_status_idx"
  ON "enrollee_records"("organizationId", "scheme", "status");
CREATE INDEX IF NOT EXISTS "enrollee_records_organizationId_lga_idx"
  ON "enrollee_records"("organizationId", "lga");
CREATE INDEX IF NOT EXISTS "enrollee_records_organizationId_facilityName_idx"
  ON "enrollee_records"("organizationId", "facilityName");

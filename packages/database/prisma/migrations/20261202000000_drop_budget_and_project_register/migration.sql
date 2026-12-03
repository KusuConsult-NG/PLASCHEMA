-- Drop the State Government's budget intelligence and project register.
--
-- This repository was forked from the Plateau State Government contact
-- centre, which answered questions about the State budget and government
-- projects from these tables. PLASCHEMA has no budget or project register to
-- publish, and the API, the dashboard page and the WhatsApp answers that used
-- them are removed (docs/PLASCHEMA_RETARGET_PLAN.md).
--
-- `PublicationStatus` stays: knowledge documents use it.
--
-- ── BEFORE APPLYING THIS ─────────────────────────────────────────────────────
--
-- Check what is in the database you are about to run it on:
--
--   SELECT count(*) FROM budget_documents;
--   SELECT count(*) FROM budget_lines;
--   SELECT count(*) FROM government_projects;
--   SELECT count(*) FROM project_observations;
--
-- A PLASCHEMA database should have none. If a copy of the State's database
-- has rows, they are the State's records: export them for the State before
-- dropping, if it wants them. This migration drops either way.
--
-- `db push` on a fresh database never creates these tables, so this file is
-- only for databases that already have them. Run it BEFORE the next
-- `db push`: a push against the new schema sees the tables as removable and
-- refuses without --accept-data-loss.

DROP TABLE IF EXISTS "project_observations";
DROP TABLE IF EXISTS "government_projects";
DROP TABLE IF EXISTS "budget_lines";
DROP TABLE IF EXISTS "budget_documents";

DROP TYPE IF EXISTS "ProjectStatus";
DROP TYPE IF EXISTS "BudgetStage";
DROP TYPE IF EXISTS "BudgetDocumentType";

-- ============================================================
-- ENTRA — 000_reset_legacy.sql  (OPTIONAL — run ONLY if you
-- previously ran the earlier draft schema: 01_schema.sql,
-- 02_rls.sql, 03_functions.sql)
--
-- The Tier-1 schema (001_tier1_schema_rls.sql) supersedes the
-- draft completely. Run this file FIRST in the Supabase SQL
-- Editor to drop the old objects, then run 001.
-- Safe to run even if the old files never ran (all IF EXISTS).
-- ============================================================

-- Old draft functions (dropped by exact signature; no-ops if absent).
drop function if exists public.create_pending_order(uuid, text, uuid, jsonb);
drop function if exists public.expire_stale_orders();
drop function if exists public.cancel_pending_order(uuid);
drop function if exists public.fulfill_order(uuid, text, text, jsonb);
drop function if exists public.mark_order_refunded(uuid);
drop function if exists public.claim_my_orders();

-- Old draft tables (dependency order).
drop table if exists public.ledger_entries cascade;
drop table if exists public.tickets        cascade;
drop table if exists public.orders         cascade;
drop table if exists public.ticket_tiers   cascade;
drop table if exists public.events         cascade;
drop table if exists public.organizations  cascade;
drop table if exists public.profiles       cascade;

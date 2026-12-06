-- Adds the subject/title and low-value category captured by triage.
-- Safe to run after 001_init.sql on existing projects. New projects that run
-- schema.sql already include these columns.

alter table public.triage_items
  add column if not exists subject_title text not null default '',
  add column if not exists item_category text not null default '';

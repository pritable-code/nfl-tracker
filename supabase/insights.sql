-- Einmal im Supabase SQL Editor ausfuehren (New query, einfuegen, Run). Wiederholbar.
-- Speichert die KI-Analysen der Seite Auswertung, damit du sie spaeter nochmal lesen kannst,
-- ohne erneut fuer den Abruf zu bezahlen. Schreiben darf nur die Serverfunktion.

create table if not exists ai_insights (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  scope_kind text not null check (scope_kind in ('week','month','season','all')),
  scope_key text not null,           -- z. B. 2026-W14, 2026-12, 2026, all
  model text not null,
  content text not null,             -- Antwort der KI (Markdown)
  bets_count int not null,
  created_at timestamptz not null default now()
);
create index if not exists ai_insights_scope on ai_insights(user_id, scope_kind, scope_key, created_at desc);

alter table ai_insights enable row level security;
drop policy if exists r on ai_insights;
create policy r on ai_insights for select to authenticated using (user_id = auth.uid() and is_app_user());

grant select on ai_insights to authenticated;
grant all on ai_insights to service_role;

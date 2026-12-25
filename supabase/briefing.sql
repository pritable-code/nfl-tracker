-- Einmal im Supabase SQL Editor ausfuehren (New query, einfuegen, Run). Wiederholbar.
-- Voraussetzung: schema.sql und walters.sql sind gelaufen. Laeuft walters.sql spaeter noch einmal, danach diese Datei erneut ausfuehren.

-- 1. Deine faire Linie aus dem Briefing, einmal pro Spiel und danach gesperrt.
--    home_line = Handicap Heimteam, wie in odds.line (Heimfavorit negativ).
create table if not exists fair_lines (
  user_id uuid not null default auth.uid(), game_id text not null references games,
  home_line numeric not null check (abs(home_line) <= 40 and home_line * 2 = floor(home_line * 2)),
  created_at timestamptz not null default now(),
  primary key (user_id, game_id)
);
alter table fair_lines enable row level security;
drop policy if exists r on fair_lines; create policy r on fair_lines for select to authenticated using (user_id = auth.uid() and is_app_user());
drop policy if exists i on fair_lines; create policy i on fair_lines for insert to authenticated with check (user_id = auth.uid() and is_app_user());
revoke all on fair_lines from anon, authenticated;
grant select on fair_lines to authenticated;
grant insert (game_id, home_line) on fair_lines to authenticated;
grant all on fair_lines to service_role;

create or replace function fair_lines_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from games where game_id = new.game_id and kickoff > now()) then
    raise exception 'Faire Linie nur vor Kickoff';
  end if;
  return new;
end $$;
drop trigger if exists fair_lines_guard on fair_lines;
create trigger fair_lines_guard before insert on fair_lines for each row execute function fair_lines_guard();

-- 2. Neue Spread-Wetten (von Hand und ps3838-Import) uebernehmen diese Linie automatisch,
--    aber nur, wenn sie vor der Wette festgelegt wurde. Eine eigene Eingabe bleibt unveraendert.
create or replace function bets_fair_line() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.market = 'spread' and new.fair_line is null then
    select case when new.side = 'home' then f.home_line else -f.home_line end into new.fair_line
    from fair_lines f where f.user_id = new.user_id and f.game_id = new.game_id and f.created_at <= new.placed_at;
  end if;
  return new;
end $$;
drop trigger if exists bets_fair_line on bets;
create trigger bets_fair_line before insert on bets for each row execute function bets_fair_line();

-- 3. Walters-Indikator: Wie oft gewinnt der Favorit mit genau n Punkten, wenn die Linie nahe n liegt?
--    Vorher zaehlte jedes Spiel mit Abstand n, auch Siege des Aussenseiters und Spiele mit ganz anderer Linie.
--    Das hat den Vorteil ueberschaetzt, vor allem rund um die 3 (14,9 % statt 9,1 %).
--    Quelle: nflverse, Saisons 2015 bis 2026 (Woche 15). Linie hoechstens 1 Punkt entfernt (ab 8: 3 Punkte, ab 18 pauschal 2 %).
create or replace view walters_margins with (security_invoker = true) as
select margin, games, share from (values
  (0, 210::bigint, 0.004::numeric), (1, 412, 0.012), (2, 1215, 0.034), (3, 1358, 0.091), (4, 1133, 0.027), (5, 623, 0.026),
  (6, 700, 0.046), (7, 701, 0.067), (8, 1220, 0.034), (9, 1034, 0.008), (10, 782, 0.031), (11, 499, 0.004),
  (12, 418, 0.012), (13, 357, 0.031), (14, 229, 0.044), (15, 189, 0.016), (16, 158, 0.044), (17, 102, 0.069),
  (18, 47, 0.02), (19, 36, 0.02), (20, 21, 0.02), (21, 7, 0.02), (22, 6, 0.02), (23, 4, 0.02), (24, 1, 0.02)
) as v(margin, games, share);
grant select on walters_margins to authenticated;

notify pgrst, 'reload schema';

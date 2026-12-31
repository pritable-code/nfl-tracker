-- Paper Betting gegen Pinnacle. Einmal im Supabase SQL Editor ausfuehren (New query, einfuegen, Run). Wiederholbar.
-- Voraussetzung: briefing.sql und closing-lines.sql sind gelaufen. Laeuft briefing.sql spaeter noch einmal,
-- danach diese Datei erneut ausfuehren. Die Serverfunktion dynamic-worker muss nicht neu deployt werden.
--
-- Paper Bets stehen in derselben Tabelle wie echte Wetten (paper = true). Abrechnung und Linie bei Kickoff
-- laufen dadurch automatisch mit. Alle bisherigen Wetten bleiben echte Wetten.

-- 1. Spalten
alter table settings add column if not exists paper_bankroll numeric not null default 2000;
alter table settings drop constraint if exists settings_paper_bankroll_min;
alter table settings add constraint settings_paper_bankroll_min check (paper_bankroll > 0);

alter table bets add column if not exists paper boolean not null default false;
alter table bets add column if not exists tag text;

-- rating_line = Startlinie des Trackers, als du deine Linie festgelegt hast. tag/note = dein Grund.
alter table fair_lines add column if not exists rating_line numeric;
alter table fair_lines add column if not exists tag text;
alter table fair_lines add column if not exists note text;
-- seen = Linie erst festgelegt oder geaendert, als die Quoten schon sichtbar waren (zaehlt nicht fuer das Urteil)
alter table fair_lines add column if not exists seen boolean not null default false;
alter table bets add column if not exists seen boolean not null default false;
alter table fair_lines drop constraint if exists fair_lines_tag;
alter table fair_lines add constraint fair_lines_tag
  check (tag is null or tag in ('rating','qb','injury','matchup','rest','motivation','weather','other'));
grant insert (rating_line, tag, note, seen) on fair_lines to authenticated;

-- 2. Paper Bet anlegen. Prueft wie place_bet(): vor Kickoff, Pinnacle-Quote hoechstens 30 Minuten alt.
--    Spread nur mit vorher festgelegter eigener Linie. Eine Paper Bet pro Spiel und Markt.
create or replace function place_paper_bet(
  p_game text, p_market text, p_side text, p_odds_id bigint default null, p_reason text default null,
  p_line numeric default null, p_price numeric default null, p_snapshot jsonb default null
) returns bigint language plpgsql security definer set search_path = public as $$
declare f fair_lines; v_id bigint;
begin
  if not is_app_user() then raise exception 'Kein Zugriff'; end if;
  perform pg_advisory_xact_lock(hashtext('paper:' || auth.uid()::text));
  select * into f from fair_lines where user_id = auth.uid() and game_id = p_game;
  if p_market = 'spread' and f.game_id is null then
    raise exception 'Leg zuerst im Briefing deine eigene Linie fest';
  end if;
  if exists (select 1 from bets where user_id = auth.uid() and game_id = p_game and market = p_market and paper) then
    raise exception 'Fuer dieses Spiel gibt es in diesem Markt schon eine Paper Bet';
  end if;
  v_id := place_bet(p_game, p_market, p_side, coalesce(nullif(trim(p_reason), ''), case when p_market = 'spread' then f.note end),
    p_snapshot, p_line, p_price, p_odds_id);
  update bets set paper = true, tag = case when p_market = 'spread' then f.tag end,
    seen = p_market = 'spread' and f.seen where id = v_id;
  return v_id;
end $$;
revoke execute on function place_paper_bet(text,text,text,bigint,text,numeric,numeric,jsonb) from public, anon;
grant execute on function place_paper_bet(text,text,text,bigint,text,numeric,numeric,jsonb) to authenticated;

-- 3. Linie nach einem Verklicken aendern: nur vor Kickoff und nur ohne Paper Bet auf den Spread.
--    Die Quoten waren da schon sichtbar, deshalb wird seen gesetzt.
create or replace function change_fair_line(p_game text, p_line numeric, p_tag text default null, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_app_user() then raise exception 'Kein Zugriff'; end if;
  perform pg_advisory_xact_lock(hashtext('paper:' || auth.uid()::text));
  if not exists (select 1 from games where game_id = p_game and kickoff > now()) then
    raise exception 'Linie nur vor Kickoff aenderbar';
  end if;
  if exists (select 1 from bets where user_id = auth.uid() and game_id = p_game and market = 'spread' and paper) then
    raise exception 'Loesch zuerst die Paper Bet auf dieses Spiel';
  end if;
  update fair_lines set home_line = p_line, tag = p_tag, note = nullif(trim(p_note), ''), seen = true
  where user_id = auth.uid() and game_id = p_game;
  if not found then raise exception 'Fuer dieses Spiel gibt es noch keine Linie'; end if;
end $$;
revoke execute on function change_fair_line(text,numeric,text,text) from public, anon;
grant execute on function change_fair_line(text,numeric,text,text) to authenticated;

notify pgrst, 'reload schema';

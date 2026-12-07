-- NFL Paper-Bet-Tracker: Datenbank. Einmal komplett im Supabase SQL Editor ausfuehren (wiederholbar).

-- Nur hier eingetragene Nutzer duerfen lesen/schreiben (siehe README, Schritt 3).
create table if not exists app_users (user_id uuid primary key);

create table if not exists settings (
  user_id uuid primary key default auth.uid(),
  blind_mode boolean not null default true,
  bankroll numeric not null default 2000,
  stake numeric not null default 10
);

create table if not exists games (
  game_id text primary key, season int not null, game_type text not null, week int not null,
  gameday date not null, gametime text, kickoff timestamptz,
  away_team text not null, home_team text not null,
  away_score int, home_score int, location text, div_game boolean,
  away_coach text, home_coach text, odds_event_id text,
  espn_home_score int, espn_away_score int, espn_final_at timestamptz
);
create index if not exists games_season on games(season, week);
create index if not exists games_teams on games(home_team, away_team);

create table if not exists injuries (
  season int, week int, team text, player_id text, player text, position text,
  report_status text, injury text, practice_status text, synced_at timestamptz not null default now(),
  primary key (season, week, team, player_id)
);

create table if not exists news (
  team text, url text, headline text not null, description text, published timestamptz,
  fetched_at timestamptz not null default now(), primary key (team, url)
);

-- line: spread = Handicap Heimteam, total/team totals = Punktelinie. price_a = Heim/Over, price_b = Auswaerts/Under.
create table if not exists odds (
  id bigint generated always as identity primary key,
  game_id text not null references games,
  market text not null check (market in ('h2h','spread','total','tt_home','tt_away')),
  line numeric, price_a numeric not null check (price_a > 1), price_b numeric not null check (price_b > 1),
  source text not null default 'pinnacle', book_updated timestamptz,
  fetched_at timestamptz not null default now()
);
create index if not exists odds_game on odds(game_id, market, fetched_at desc);
-- is_main = false: Nachbarlinie (alternate line) fuer den Vergleich, nicht fuer Closing Lines.
alter table odds add column if not exists is_main boolean not null default true;

create table if not exists tips (
  user_id uuid not null default auth.uid(), game_id text not null references games,
  fair_spread numeric not null, fair_total numeric not null,
  fair_tt_home numeric not null, fair_tt_away numeric not null,
  home_win_prob numeric not null check (home_win_prob between 0 and 100),
  blind boolean not null default true, created_at timestamptz not null default now(),
  primary key (user_id, game_id)
);

-- Merkt, wenn Quoten ohne vorherigen Tipp sichtbar waren (dann ist ein spaeterer Tipp nicht blind).
create table if not exists odds_seen (
  user_id uuid not null default auth.uid(), game_id text not null references games,
  primary key (user_id, game_id)
);

create table if not exists bets (
  id bigint generated always as identity primary key,
  user_id uuid not null, game_id text not null references games,
  market text not null check (market in ('h2h','spread','total','tt_home','tt_away')),
  side text not null check (side in ('home','away','over','under')),
  line numeric, price numeric not null check (price > 1), stake numeric not null,
  source text not null, reason text, blind boolean not null,
  quote_time timestamptz not null, placed_at timestamptz not null default now(),
  snapshot jsonb,
  result text check (result in ('win','loss','push')), profit numeric,
  close_line numeric, close_price numeric, close_other numeric, close_time timestamptz,
  clv numeric, clv_points numeric
);

create or replace function is_app_user() returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from app_users where user_id = auth.uid()) $$;

create or replace function can_see_odds(g text) returns boolean language sql stable security definer set search_path = public as
$$ select is_app_user() and (
     exists (select 1 from tips where user_id = auth.uid() and game_id = g)
     or exists (select 1 from settings where user_id = auth.uid() and not blind_mode)
     or exists (select 1 from games where game_id = g and kickoff <= now())) $$;

-- Tipp: Zeitstempel und Blind-Status setzt die Datenbank; nach Kickoff nicht mehr moeglich.
create or replace function tips_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from games where game_id = new.game_id and kickoff > now()) then
    raise exception 'Tipp nur vor Kickoff moeglich';
  end if;
  new.created_at := now();
  new.blind := coalesce((select blind_mode from settings where user_id = new.user_id), true)
    and not exists (select 1 from odds_seen where user_id = new.user_id and game_id = new.game_id);
  return new;
end $$;
drop trigger if exists tips_guard on tips;
create trigger tips_guard before insert on tips for each row execute function tips_guard();

-- Einzige Moeglichkeit, eine Bet anzulegen. Quote kommt aus dem letzten Abruf (max. 30 Minuten alt);
-- nur fuer Team Totals ohne Abruf sind manuelle Werte erlaubt.
create or replace function place_bet(
  p_game text, p_market text, p_side text, p_reason text default null, p_snapshot jsonb default null,
  p_line numeric default null, p_price numeric default null, p_odds_id bigint default null
) returns bigint language plpgsql security definer set search_path = public as $$
declare o odds; v_line numeric; v_price numeric; v_source text; v_time timestamptz; v_id bigint;
begin
  if not is_app_user() then raise exception 'Kein Zugriff'; end if;
  if not exists (select 1 from games where game_id = p_game and kickoff > now()) then
    raise exception 'Bet nur vor Kickoff moeglich';
  end if;
  if not ((p_market in ('h2h','spread') and p_side in ('home','away'))
       or (p_market in ('total','tt_home','tt_away') and p_side in ('over','under'))) then
    raise exception 'Seite passt nicht zum Markt';
  end if;
  if not can_see_odds(p_game) then raise exception 'Erst den Blind-Tipp speichern'; end if;
  if p_odds_id is not null and p_price is null then
    select * into o from odds where id = p_odds_id and game_id = p_game and market = p_market;
    if o.id is null then raise exception 'Quote nicht gefunden: bitte neu laden'; end if;
    if exists (select 1 from odds x where x.game_id = p_game and x.market = p_market
               and x.is_main = o.is_main and x.fetched_at > o.fetched_at) then
      raise exception 'Quote hat sich geaendert: bitte neu laden';
    end if;
  else
    select * into o from odds where game_id = p_game and market = p_market and is_main
      order by fetched_at desc, id desc limit 1;
  end if;
  if p_price is not null then
    if p_market not in ('tt_home','tt_away') then raise exception 'Manuelle Quote nur fuer Team Totals'; end if;
    if o.id is not null and o.fetched_at > now() - interval '30 minutes' then
      raise exception 'Es gibt eine aktuelle Quote, manuell nicht erlaubt';
    end if;
    if p_line is null then raise exception 'Linie fehlt'; end if;
    v_line := p_line; v_price := p_price; v_source := 'manuell'; v_time := now();
  else
    if o.id is null or o.fetched_at < now() - interval '30 minutes' then
      raise exception 'Keine aktuelle Quote: bitte Quoten aktualisieren';
    end if;
    v_line := case when p_market = 'spread' and p_side = 'away' then -o.line else o.line end;
    v_price := case when p_side in ('home','over') then o.price_a else o.price_b end;
    v_source := o.source; v_time := o.fetched_at;
  end if;
  insert into bets(user_id, game_id, market, side, line, price, stake, source, reason, blind, quote_time, snapshot)
  values (auth.uid(), p_game, p_market, p_side, v_line, v_price,
    coalesce((select stake from settings where user_id = auth.uid()), 10), v_source, p_reason,
    coalesce((select blind from tips where user_id = auth.uid() and game_id = p_game), false), v_time, p_snapshot)
  returning id into v_id;
  return v_id;
end $$;

-- ESPN-Endstand in home_score/away_score uebernehmen: bis 5 Std. nach Kickoff immer
-- (nflverse koennte dann noch einen Zwischenstand haben), danach nur, solange nflverse keinen Stand hat.
create or replace function games_espn_score() returns trigger language plpgsql set search_path = public as $$
begin
  if new.espn_final_at is not null and new.espn_home_score is not null and new.espn_away_score is not null
     and (new.home_score is null or new.away_score is null or new.kickoff > now() - interval '5 hours') then
    new.home_score := new.espn_home_score;
    new.away_score := new.espn_away_score;
  end if;
  return new;
end $$;
drop trigger if exists games_espn_score on games;
create trigger games_espn_score before insert or update on games for each row execute function games_espn_score();

-- Abrechnung: sofort, wenn ESPN das Spiel als beendet meldet, oder sobald nflverse einen Endstand hat.
-- nflverse traegt Ergebnisse erst nach Spielende ein (waehrend des Spiels bleibt das Feld leer);
-- zur Sicherheit trotzdem fruehestens 2,5 Stunden nach Kickoff.
create or replace function settle_bets() returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update bets b set result = r.result,
    profit = case r.result when 'win' then round(b.stake * (b.price - 1), 2) when 'loss' then -b.stake else 0 end
  from (
    select b2.id, case when x.d > 0 then 'win' when x.d < 0 then 'loss' else 'push' end as result
    from bets b2 join games g on g.game_id = b2.game_id
    cross join lateral (select case
      when b2.market in ('h2h','spread') then
        (case when b2.side = 'home' then g.home_score - g.away_score else g.away_score - g.home_score end)
        + (case when b2.market = 'spread' then b2.line else 0 end)
      else
        (case b2.market when 'total' then g.home_score + g.away_score when 'tt_home' then g.home_score else g.away_score end
         - b2.line) * (case when b2.side = 'over' then 1 else -1 end)
      end as d) x
    where g.home_score is not null and g.away_score is not null
      and (g.espn_final_at is not null or g.kickoff < now() - interval '150 minutes')
  ) r where b.id = r.id and (b.result is distinct from r.result);
  get diagnostics n = row_count;
  return n;
end $$;

-- Import aus dem ps3838-Export (Seite: Wetten -> ps3838-Import). Jede ps3838-Wett-Nr. nur einmal.
-- placed = Zeit im Export (GMT-4), day = Spieltag im Export, a/b = Teams (Kuerzel), kind = spread|total|tt|h2h,
-- team = Team der Wette (spread, tt, h2h), ou = over|under (total, tt).
create or replace function import_ps3838(p_rows jsonb) returns int language plpgsql security definer set search_path = public as $$
declare r record; g games%rowtype; n int; added int := 0; v_market text; v_side text;
begin
  if not is_app_user() then raise exception 'Kein Zugriff'; end if;
  for r in select * from jsonb_to_recordset(p_rows) as x(bid text, placed text, day date, a text, b text,
      kind text, team text, ou text, line numeric, price numeric, stake numeric)
  loop
    if r.bid is null or r.bid !~ '^[0-9]{1,20}$' then raise exception 'Ungueltige Wett-Nr.: %', r.bid; end if;
    if exists (select 1 from bets where user_id = auth.uid() and source = 'ps3838' and reason = 'ps3838 #' || r.bid) then continue; end if;
    if r.price is null or r.price <= 1 or r.stake is null or r.stake <= 0 then raise exception 'Wette %: Quote oder Einsatz ungueltig', r.bid; end if;
    if r.kind <> 'h2h' and (r.line is null or r.line * 2 <> floor(r.line * 2)) then raise exception 'Wette %: nur ganze oder halbe Punkte', r.bid; end if;
    select count(*) into n from games where gameday between r.day - 1 and r.day + 1
      and ((home_team = r.a and away_team = r.b) or (home_team = r.b and away_team = r.a));
    if n <> 1 then raise exception 'Wette %: Spiel % gegen % am % nicht gefunden', r.bid, r.a, r.b, r.day; end if;
    select * into g from games where gameday between r.day - 1 and r.day + 1
      and ((home_team = r.a and away_team = r.b) or (home_team = r.b and away_team = r.a));
    if r.kind in ('spread','h2h') then
      if r.team not in (g.home_team, g.away_team) then raise exception 'Wette %: Team passt nicht', r.bid; end if;
      v_market := r.kind; v_side := case when r.team = g.home_team then 'home' else 'away' end;
    elsif r.kind = 'total' and r.ou in ('over','under') then
      v_market := 'total'; v_side := r.ou;
    elsif r.kind = 'tt' and r.ou in ('over','under') and r.team in (g.home_team, g.away_team) then
      v_market := case when r.team = g.home_team then 'tt_home' else 'tt_away' end; v_side := r.ou;
    else
      raise exception 'Wette %: Markt nicht unterstuetzt', r.bid;
    end if;
    insert into bets (user_id, game_id, market, side, line, price, stake, source, reason, blind, quote_time, placed_at)
    values (auth.uid(), g.game_id, v_market, v_side, case when v_market = 'h2h' then null else r.line end, r.price, r.stake,
      'ps3838', 'ps3838 #' || r.bid, false, (r.placed || '-04')::timestamptz, (r.placed || '-04')::timestamptz);
    added := added + 1;
  end loop;
  perform settle_bets();
  return added;
end $$;
revoke execute on function import_ps3838(jsonb) from public, anon;
grant execute on function import_ps3838(jsonb) to authenticated;

-- Kickoff aus US-Eastern-Zeit berechnen.
create or replace function games_kickoff() returns trigger language plpgsql as $$
begin
  new.kickoff := (new.gameday + coalesce(nullif(new.gametime,''), '13:00')::time) at time zone 'America/New_York';
  return new;
end $$;
drop trigger if exists games_kickoff on games;
create trigger games_kickoff before insert or update on games for each row execute function games_kickoff();

-- Zugriffsregeln
do $$ declare t text; begin
  foreach t in array array['app_users','settings','games','injuries','news','odds','tips','odds_seen','bets'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

drop policy if exists p on settings;  create policy p on settings for all to authenticated
  using (user_id = auth.uid() and is_app_user()) with check (user_id = auth.uid() and is_app_user());
drop policy if exists p on games;     create policy p on games for select to authenticated using (is_app_user());
drop policy if exists p on injuries;  create policy p on injuries for select to authenticated using (is_app_user());
drop policy if exists p on news;      create policy p on news for select to authenticated using (is_app_user());
drop policy if exists p on odds;      create policy p on odds for select to authenticated using (can_see_odds(game_id));
drop policy if exists r on tips;      create policy r on tips for select to authenticated using (user_id = auth.uid() and is_app_user());
drop policy if exists i on tips;      create policy i on tips for insert to authenticated with check (user_id = auth.uid() and is_app_user());
drop policy if exists r on odds_seen; create policy r on odds_seen for select to authenticated using (user_id = auth.uid() and is_app_user());
drop policy if exists i on odds_seen; create policy i on odds_seen for insert to authenticated with check (user_id = auth.uid() and is_app_user());
drop policy if exists r on bets;      create policy r on bets for select to authenticated using (user_id = auth.uid() and is_app_user());
drop policy if exists d on bets;      create policy d on bets for delete to authenticated
  using (user_id = auth.uid() and is_app_user() and exists (select 1 from games g where g.game_id = bets.game_id and g.kickoff > now()));

-- Rechte fuer die Data API (Zeilenschutz oben gilt zusaetzlich)
grant usage on schema public to authenticated, service_role;
grant select on games, injuries, news, odds, tips, odds_seen, bets, settings to authenticated;
grant insert on tips, odds_seen, settings to authenticated;
grant update on settings to authenticated;
grant delete on bets to authenticated;
grant all on app_users, settings, games, injuries, news, odds, tips, odds_seen, bets to service_role;
revoke all on app_users from anon, authenticated;
revoke execute on function settle_bets() from public, anon, authenticated;
grant execute on function settle_bets() to service_role;
revoke execute on function place_bet(text,text,text,text,jsonb,numeric,numeric,bigint) from public, anon;
grant execute on function place_bet(text,text,text,text,jsonb,numeric,numeric,bigint) to authenticated;

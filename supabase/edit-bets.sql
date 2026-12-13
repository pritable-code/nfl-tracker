-- Einmal im Supabase SQL Editor ausfuehren (New query, einfuegen, Run). Wiederholbar.
-- 1. Blind-Tipp entfernt: Quoten sind immer sichtbar.
-- 2. Mindesteinsatz 22 EUR (Standard-Einsatz und neue manuelle Wetten).
-- 3. Erfasste Wetten lassen sich bearbeiten (Einsatz, Quote, Linie, Notiz).

-- 1. Blind-Tipp aus
update settings set blind_mode = false where blind_mode;
alter table settings alter column blind_mode set default false;
create or replace function can_see_odds(g text) returns boolean language sql stable security definer set search_path = public as
$$ select is_app_user() $$;

-- 2. Mindesteinsatz 22 EUR
update settings set stake = 22 where stake < 22;
alter table settings alter column stake set default 22;
alter table settings drop constraint if exists settings_stake_min;
alter table settings add constraint settings_stake_min check (stake >= 22);

create or replace function place_manual_bet(
  p_game text, p_market text, p_side text, p_line numeric, p_price numeric,
  p_stake numeric, p_reason text default null
) returns bigint language plpgsql security definer set search_path = public as $$
declare v_id bigint;
begin
  if not is_app_user() then raise exception 'Kein Zugriff'; end if;
  if not exists (select 1 from games where game_id = p_game and kickoff > now()) then
    raise exception 'Wette nur vor Kickoff moeglich';
  end if;
  if not ((p_market in ('h2h','spread') and p_side in ('home','away'))
       or (p_market in ('total','tt_home','tt_away') and p_side in ('over','under'))) then
    raise exception 'Seite passt nicht zum Markt';
  end if;
  if p_price is null or p_price <= 1 then raise exception 'Quote muss groesser als 1 sein (Dezimalquote)'; end if;
  if p_stake is null or p_stake < 22 then raise exception 'Mindesteinsatz ist 22 EUR'; end if;
  if p_market = 'h2h' then
    p_line := null;
  else
    if p_line is null then raise exception 'Linie fehlt'; end if;
    if (p_line * 2) <> floor(p_line * 2) then raise exception 'Nur ganze oder halbe Punkte (z. B. -3 oder -3.5)'; end if;
  end if;
  insert into bets(user_id, game_id, market, side, line, price, stake, source, reason, blind, quote_time)
  values (auth.uid(), p_game, p_market, p_side, p_line, p_price, p_stake, 'manuell', p_reason, false, now())
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function place_manual_bet(text,text,text,numeric,numeric,numeric,text) from public, anon;
grant execute on function place_manual_bet(text,text,text,numeric,numeric,numeric,text) to authenticated;

-- 3. Wette bearbeiten. Auch nach Kickoff moeglich (zum Korrigieren von Tippfehlern);
-- Bei ps3838-Importen bleibt die Notiz (ps3838 #Nr.) unveraendert, sonst wuerde der Import sie doppelt anlegen.
-- Eine schon abgerechnete Wette wird mit den neuen Werten neu abgerechnet.
create or replace function update_bet(
  p_id bigint, p_stake numeric, p_price numeric, p_line numeric default null, p_reason text default null
) returns void language plpgsql security definer set search_path = public as $$
declare b bets;
begin
  if not is_app_user() then raise exception 'Kein Zugriff'; end if;
  select * into b from bets where id = p_id and user_id = auth.uid();
  if b.id is null then raise exception 'Wette nicht gefunden'; end if;
  if p_stake is null or p_stake <= 0 then raise exception 'Einsatz muss groesser als 0 sein'; end if;
  if p_price is null or p_price <= 1 then raise exception 'Quote muss groesser als 1 sein (Dezimalquote)'; end if;
  if b.market = 'h2h' then
    p_line := null;
  else
    if p_line is null then raise exception 'Linie fehlt'; end if;
    if (p_line * 2) <> floor(p_line * 2) then raise exception 'Nur ganze oder halbe Punkte (z. B. -3 oder -3.5)'; end if;
  end if;
  update bets set stake = p_stake, price = p_price, line = p_line, reason = case when b.source = 'ps3838' then b.reason else nullif(trim(p_reason), '') end,
    result = null, profit = null
  where id = p_id;
  perform settle_bets();
end $$;
revoke execute on function update_bet(bigint,numeric,numeric,numeric,text) from public, anon;
grant execute on function update_bet(bigint,numeric,numeric,numeric,text) to authenticated;

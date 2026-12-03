-- Einmal im Supabase SQL Editor ausfuehren (New query, einfuegen, Run).
-- Erlaubt es, eigene Wetten mit selbst eingegebener Linie, Quote und Einsatz zu loggen.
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
  if p_stake is null or p_stake <= 0 then raise exception 'Einsatz muss groesser als 0 sein'; end if;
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

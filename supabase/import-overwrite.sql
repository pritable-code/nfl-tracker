-- Einmal im Supabase SQL Editor ausfuehren (New query, einfuegen, Run). Wiederholbar.
-- Muss nach schema.sql und tracking.sql laufen (die enthalten eine aeltere Fassung von import_ps3838).
-- Aendert settle_bets() nicht, auto-settle.sql muss danach also nicht erneut laufen.
--
-- ps3838-Import ueberschreibt passende Handwetten: Hat eine Zeile replace_id, wird diese manuell
-- erfasste Wette mit den ps3838-Werten (Linie, Quote, Einsatz, Zeit, Wett-Nr.) ueberschrieben statt
-- eine zweite Wette anzulegen. Eine schon abgerechnete Wette wird neu abgerechnet.
-- Die Notiz der Handwette bleibt hinter der Wett-Nr. erhalten: "ps3838 #123 · Notiz".
-- placed = Zeit im Export (GMT-4), day = Spieltag im Export, a/b = Teams (Kuerzel), kind = spread|total|tt|h2h,
-- team = Team der Wette (spread, tt, h2h), ou = over|under (total, tt), replace_id = id der Handwette (optional).
create or replace function import_ps3838(p_rows jsonb) returns int language plpgsql security definer set search_path = public as $$
declare r record; g games%rowtype; m bets%rowtype; n int; added int := 0; v_market text; v_side text; v_line numeric; v_at timestamptz;
begin
  if not is_app_user() then raise exception 'Kein Zugriff'; end if;
  for r in select * from jsonb_to_recordset(p_rows) as x(bid text, placed text, day date, a text, b text,
      kind text, team text, ou text, line numeric, price numeric, stake numeric, replace_id bigint)
  loop
    if r.bid is null or r.bid !~ '^[0-9]{1,20}$' then raise exception 'Ungueltige Wett-Nr.: %', r.bid; end if;
    -- schon importiert (auch "ps3838 #123 · Notiz")
    if exists (select 1 from bets where user_id = auth.uid() and source = 'ps3838'
               and split_part(reason, ' ', 1) = 'ps3838' and split_part(reason, ' ', 2) = '#' || r.bid) then continue; end if;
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
    v_line := case when v_market = 'h2h' then null else r.line end;
    v_at := (r.placed || '-04')::timestamptz;

    if r.replace_id is not null then
      select * into m from bets where id = r.replace_id and user_id = auth.uid() for update;
      if m.id is null then raise exception 'Wette %: Handwette % nicht gefunden', r.bid, r.replace_id; end if;
      if m.source = 'ps3838' then raise exception 'Wette %: Wette % ist schon ein ps3838-Import', r.bid, r.replace_id; end if;
      if m.game_id <> g.game_id or m.market <> v_market or m.side <> v_side then
        raise exception 'Wette %: Handwette % hat ein anderes Spiel, einen anderen Markt oder eine andere Seite', r.bid, r.replace_id;
      end if;
      update bets set line = v_line, price = r.price, stake = r.stake, source = 'ps3838',
        reason = 'ps3838 #' || r.bid || coalesce(' · ' || nullif(trim(m.reason), ''), ''),
        quote_time = v_at, placed_at = v_at, result = null, profit = null
      where id = m.id;
    else
      insert into bets (user_id, game_id, market, side, line, price, stake, source, reason, blind, quote_time, placed_at)
      values (auth.uid(), g.game_id, v_market, v_side, v_line, r.price, r.stake,
        'ps3838', 'ps3838 #' || r.bid, false, v_at, v_at);
    end if;
    added := added + 1;
  end loop;
  perform settle_bets();
  return added;
end $$;
revoke execute on function import_ps3838(jsonb) from public, anon;
grant execute on function import_ps3838(jsonb) to authenticated;

notify pgrst, 'reload schema';

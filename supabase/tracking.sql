-- Einmal im Supabase SQL Editor ausfuehren (New query, einfuegen, Run).
-- 1) Abrechnung ohne CLV/Closing Lines.  2) Import aus dem ps3838-Export auf der Seite Wetten.

-- Abrechnung aus den Endstaenden (nflverse), fruehestens 5 Stunden nach Kickoff. Kein CLV mehr.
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
      -- Ergebnis erst 5 Stunden nach Kickoff werten
      and g.kickoff < now() - interval '5 hours'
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

notify pgrst, 'reload schema';

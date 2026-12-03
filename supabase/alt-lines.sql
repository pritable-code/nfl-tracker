-- Einmal im Supabase SQL Editor ausfuehren (New query, einfuegen, Run), BEVOR der neue Edge-Function-Code deployt wird.
-- Erlaubt Nachbarlinien (alternate lines) fuer Spread und Team Totals: Spalte is_main, Bets auf Nachbarlinien,
-- Closing Lines nur aus Hauptlinien.
alter table odds add column if not exists is_main boolean not null default true;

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

-- Closing Line (letzter Abruf hoechstens 30 Minuten vor Kickoff) und Abrechnung.
-- CLV = eigene Quote x margenbereinigte Closing-Wahrscheinlichkeit - 1, nur bei gleicher Linie.
-- clv_points > 0 bedeutet: eigene Linie besser als Closing.
create or replace function settle_bets() returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update bets b set
    close_line = c.line, close_price = c.own, close_other = c.other, close_time = c.fetched_at,
    clv = case when b.line is not distinct from c.line
      then round(b.price * (1/c.own) / (1/c.own + 1/c.other) - 1, 5) end,
    clv_points = case
      when b.market = 'h2h' then null
      when b.market = 'spread' then b.line - c.line
      when b.side = 'over' then c.line - b.line
      else b.line - c.line end
  from (
    select b2.id, l.fetched_at,
      case when b2.market = 'spread' and b2.side = 'away' then -l.line else l.line end as line,
      case when b2.side in ('home','over') then l.price_a else l.price_b end as own,
      case when b2.side in ('home','over') then l.price_b else l.price_a end as other
    from bets b2
    join games g on g.game_id = b2.game_id and g.kickoff <= now()
    join lateral (select * from odds o where o.game_id = b2.game_id and o.market = b2.market and o.is_main
      and o.fetched_at <= g.kickoff and o.fetched_at >= g.kickoff - interval '30 minutes'
      order by o.fetched_at desc, o.id desc limit 1) l on true
    where b2.close_time is null
  ) c where b.id = c.id;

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

notify pgrst, 'reload schema';

-- Einmal im Supabase SQL Editor ausfuehren (New query, einfuegen, Run). Danach dynamic-worker neu deployen.
-- Abrechnung voll automatisch kurz nach Spielende, auch wenn ESPN nicht erreichbar ist.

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


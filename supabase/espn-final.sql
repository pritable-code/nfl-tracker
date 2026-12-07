-- Einmal im Supabase SQL Editor ausfuehren (New query, einfuegen, Run), dann die Funktion neu deployen.
-- Abrechnung direkt nach Spielende: ESPN meldet "Final", sobald das Spiel vorbei ist.

-- ESPN-Endstand je Spiel (von der Serverfunktion gefuellt)
alter table games add column if not exists espn_home_score int;
alter table games add column if not exists espn_away_score int;
alter table games add column if not exists espn_final_at timestamptz;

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

-- Abrechnung: sofort, wenn ESPN das Spiel als beendet meldet. Sonst wie bisher aus nflverse,
-- fruehestens 5 Stunden nach Kickoff.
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
      and (g.espn_final_at is not null or g.kickoff < now() - interval '5 hours')
  ) r where b.id = r.id and (b.result is distinct from r.result);
  get diagnostics n = row_count;
  return n;
end $$;

notify pgrst, 'reload schema';

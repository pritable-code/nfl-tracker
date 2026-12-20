-- Schlusslinie (Linie bei Kickoff) und Linienbewegung seit deiner Wette.
-- Einmal im Supabase SQL Editor ausfuehren (New query, einfuegen, Run). Wiederholbar, Reihenfolge egal.
--
-- Die Funktion dynamic-worker ruft kurz vor jedem Kickoff-Slot einmal die Pinnacle-Quoten ab, aber nur,
-- wenn du fuer ein Spiel in diesem Slot schon eine offene Wette erfasst hast (Hauptmaerkte 3 Credits pro Slot,
-- Team Totals 1 Credit pro Spiel mit Team-Total-Wette). close_bets() vergleicht danach jede Wette mit dem
-- letzten Abruf vor Kickoff (hoechstens 90 Minuten alt).
--
-- Spalten (gab es schon, waren seit dem Entfernen von CLV leer), alle aus Sicht deiner Seite:
--   close_line   Linie bei Kickoff (Spread: aus Sicht deines Teams, z. B. -2.5)
--   close_price  Quote deiner Seite bei Kickoff, close_other = Quote der Gegenseite
--   close_time   Zeitpunkt dieses Abrufs
--   clv_points   Punkte, die du gegenueber der Schlusslinie besser (+) oder schlechter (-) liegst
--                (Spread: deine Linie minus Schlusslinie; Over: Schluss minus deine; Under: deine minus Schluss)
--   clv          Quoten-Vorteil gegen die faire Schlussquote (ohne Marge), nur bei gleicher Linie oder Moneyline.
--                0.02 = deine Quote war 2 % besser als die faire Quote bei Kickoff.

alter table bets add column if not exists close_line numeric;
alter table bets add column if not exists close_price numeric;
alter table bets add column if not exists close_other numeric;
alter table bets add column if not exists close_time timestamptz;
alter table bets add column if not exists clv numeric;
alter table bets add column if not exists clv_points numeric;

create or replace function close_bets() returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update bets b set close_line = c.cl, close_price = c.cp, close_other = c.co, close_time = c.ct,
    clv_points = c.pts, clv = c.clv
  from (
    select x.id, x.cl, x.cp, x.co, x.ct,
      case when x.market = 'h2h' or x.line is null or x.cl is null then null
           when x.market = 'spread' then x.line - x.cl
           when x.side = 'over' then x.cl - x.line
           else x.line - x.cl end as pts,
      case when x.market = 'h2h' or x.line = x.cl
           then round(x.price * (1 / x.cp) / (1 / x.cp + 1 / x.co) - 1, 4) end as clv
    from (
      select b2.id, b2.market, b2.side, b2.line, b2.price, o.fetched_at as ct,
        case when b2.market = 'spread' and b2.side = 'away' then -o.line when b2.market = 'h2h' then null else o.line end as cl,
        case when b2.side in ('home','over') then o.price_a else o.price_b end as cp,
        case when b2.side in ('home','over') then o.price_b else o.price_a end as co
      from bets b2 join games g on g.game_id = b2.game_id
      cross join lateral (
        select * from odds o where o.game_id = b2.game_id and o.market = b2.market and o.is_main
          and o.fetched_at <= g.kickoff and o.fetched_at > g.kickoff - interval '90 minutes'
        order by o.fetched_at desc, o.id desc limit 1) o
      where g.kickoff < now()
    ) x
  ) c
  where b.id = c.id and (b.close_time is distinct from c.ct or b.clv_points is distinct from c.pts
    or b.clv is distinct from c.clv or b.close_line is distinct from c.cl);
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function close_bets() from public, anon, authenticated;
grant execute on function close_bets() to service_role;

notify pgrst, 'reload schema';

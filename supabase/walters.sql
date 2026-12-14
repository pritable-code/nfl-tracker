-- Einmal im Supabase SQL Editor ausfuehren (New query, einfuegen, Run). Wiederholbar.
-- Billy-Walters-Indikator fuer Spread-Wetten:
--   Pro Wette deine eigene faire Linie (fair_line), aus Sicht derselben Seite wie die Wette.
--   Beispiel: Wette BUF -3, deine Linie BUF -9 -> 6 Punkte Vorteil.
--   Die Punkte werden ueber die Haeufigkeit der Endstand-Differenzen (Key Numbers 3, 7, 10, 14 ...)
--   in Prozentpunkte Cover-Wahrscheinlichkeit umgerechnet und daraus 0 bis 3 Units empfohlen.
-- Aendert keine bestehenden Funktionen; settle_bets/import_ps3838/update_bet bleiben, wie sie sind.

-- 1. Spalten
alter table bets add column if not exists fair_line numeric;
alter table settings add column if not exists walters_unit numeric not null default 22;
alter table settings drop constraint if exists settings_walters_unit_min;
alter table settings add constraint settings_walters_unit_min check (walters_unit >= 22);

-- 2. Wie oft endet ein Spiel mit genau n Punkten Differenz? Seit 2015 (Extrapunkt von der 15-Yard-Linie).
create or replace view walters_margins with (security_invoker = true) as
select abs(home_score - away_score) as margin, count(*) as games,
       count(*)::numeric / sum(count(*)) over () as share
from games
where season >= 2015 and home_score is not null and away_score is not null
group by 1;
grant select on walters_margins to authenticated;

-- 3. Vorteil in Prozentpunkten Cover-Wahrscheinlichkeit (Push zaehlt halb), positiv = Linie besser als deine.
-- Jeder halbe Punkt zwischen Buchmacher-Linie und deiner Linie zaehlt die halbe Haeufigkeit der Zahl, die er beruehrt:
-- von -4 auf -3 also (Anteil 4 + Anteil 3) / 2.
create or replace function walters_edge(p_line numeric, p_fair numeric) returns numeric
language plpgsql stable security definer set search_path = public as $$
declare x numeric; hi numeric; s numeric := 0; sh jsonb;
begin
  if p_line is null or p_fair is null then return null; end if;
  select coalesce(jsonb_object_agg(margin::text, share), '{}') into sh from walters_margins;
  x := least(p_line, p_fair); hi := greatest(p_line, p_fair);
  while x < hi loop
    s := s + coalesce((sh ->> (abs(case when x = floor(x) then x else x + 0.5 end))::int::text)::numeric, 0) / 2;
    x := x + 0.5;
  end loop;
  return sign(p_line - p_fair) * s;
end $$;

-- 4. Empfohlene Units: Cover-Wahrscheinlichkeit (50 % + Vorteil) minus Break-even der Quote (1 / Quote).
-- ab 3 Prozentpunkten 1 Unit, ab 6 2 Units, ab 9 3 Units (Maximum, wie bei Walters).
create or replace function walters_units(p_edge numeric, p_price numeric) returns int
language sql immutable as $$
  select case when p_edge is null or p_price is null then null
    when 0.5 + p_edge - 1 / p_price >= 0.09 then 3
    when 0.5 + p_edge - 1 / p_price >= 0.06 then 2
    when 0.5 + p_edge - 1 / p_price >= 0.03 then 1
    else 0 end
$$;

-- 5. Auswertung pro Wette (fuer die Auswertungsseite und spaetere Analysen). Nur Spread-Wetten mit fairer Linie.
create or replace view bets_walters with (security_invoker = true) as
select b.id, b.user_id, b.game_id, b.side, b.line, b.fair_line, b.price, b.stake, b.result, b.profit, b.placed_at,
       b.line - b.fair_line as points,
       x.edge,
       walters_units(x.edge, b.price) as units,
       walters_units(x.edge, b.price) * coalesce(s.walters_unit, 22) as walters_stake,
       case when b.result is null then null
            else round(walters_units(x.edge, b.price) * coalesce(s.walters_unit, 22) * b.profit / b.stake, 2) end as walters_profit
from bets b
left join settings s on s.user_id = b.user_id
cross join lateral (select walters_edge(b.line, b.fair_line) as edge) x
where b.market = 'spread' and b.fair_line is not null;
grant select on bets_walters to authenticated;

-- 6. Faire Linie setzen oder loeschen (null). Auch nach Kickoff, damit du alte Wetten nachtragen kannst.
create or replace function set_fair_line(p_id bigint, p_fair numeric) returns void
language plpgsql security definer set search_path = public as $$
declare b bets;
begin
  if not is_app_user() then raise exception 'Kein Zugriff'; end if;
  select * into b from bets where id = p_id and user_id = auth.uid();
  if b.id is null then raise exception 'Wette nicht gefunden'; end if;
  if p_fair is not null then
    if b.market <> 'spread' then raise exception 'Faire Linie gibt es nur fuer Spread-Wetten'; end if;
    if (p_fair * 2) <> floor(p_fair * 2) then raise exception 'Faire Linie: nur ganze oder halbe Punkte (z. B. -9 oder -8.5)'; end if;
    if abs(p_fair) > 40 then raise exception 'Faire Linie ist unplausibel'; end if;
  end if;
  update bets set fair_line = p_fair where id = p_id;
end $$;
revoke execute on function set_fair_line(bigint,numeric) from public, anon;
grant execute on function set_fair_line(bigint,numeric) to authenticated;
revoke execute on function walters_edge(numeric,numeric) from public, anon;
grant execute on function walters_edge(numeric,numeric) to authenticated;

// Edge Function "nfl": holt NFL-Daten, News und Pinnacle-Referenzquoten.
// Secrets: ODDS_API_KEY, CRON_SECRET. "Verify JWT" ausschalten, die Pruefung passiert hier.
import { createClient } from "npm:@supabase/supabase-js@2";
import { altRows, espnFinals, gameRows, injuryRows, matchGame, newsRows, oddsRows, type OddsEvent, parseCsv, TEAMS } from "./logic.ts";

const env = (k: string) => Deno.env.get(k) ?? "";
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
};
const NFLVERSE = "https://github.com/nflverse/nflverse-data/releases/download";
const ODDS = "https://api.the-odds-api.com/v4/sports/americanfootball_nfl";

async function check<T>(p: PromiseLike<{ data: T; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(error.message);
  return data;
}
async function upsert(table: string, rows: unknown[], onConflict: string) {
  for (let i = 0; i < rows.length; i += 500) {
    await check(db.from(table).upsert(rows.slice(i, i + 500) as never, { onConflict }));
  }
}
async function csv(url: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`nflverse ${r.status}`);
  return parseCsv(await r.text());
}
const currentSeason = () => { const d = new Date(); return d.getUTCMonth() < 2 ? d.getUTCFullYear() - 1 : d.getUTCFullYear(); };

// full = gesamte Historie seit 1999, sonst nur laufende Saison
async function syncNfl(full: boolean) {
  const season = currentSeason();
  let rows = await csv(`${NFLVERSE}/schedules/games.csv`);
  const { count } = await db.from("games").select("*", { count: "exact", head: true });
  if (!full && (count ?? 0) > 1000) rows = rows.filter((r) => Number(r.season) >= season);
  const games = gameRows(rows);
  await upsert("games", games, "game_id");
  let injuries = 0;
  try {
    const inj = injuryRows(await csv(`${NFLVERSE}/injuries/injuries_${season}.csv`));
    await upsert("injuries", inj, "season,week,team,player_id");
    injuries = inj.length;
  } catch (e) {
    return { games: games.length, injuries, warnung: `Injuries nicht geladen: ${(e as Error).message}` };
  }
  return { games: games.length, injuries };
}

// ESPN-Scoreboard: Endstand direkt nach Spielende (nflverse hat kein "beendet"-Feld und kommt spaeter).
// Nur fuer Spiele, die vor 2 Std. bis 3 Tagen angepfiffen wurden und noch keinen ESPN-Endstand haben.
async function syncFinals() {
  const now = Date.now();
  const games = await check(db.from("games").select("game_id,home_team,away_team,kickoff").is("espn_final_at", null)
    .lt("kickoff", new Date(now - 2 * 3600e3).toISOString()).gt("kickoff", new Date(now - 3 * 864e5).toISOString()));
  if (!games?.length) return 0;
  // ESPN zaehlt Tage nach US-Ostkuestenzeit: je Spiel den Tag davor und den Tag selbst abfragen (einzeln, kein Bereich)
  const ymd = (t: number) => new Date(t).toISOString().slice(0, 10).replaceAll("-", "");
  const days = [...new Set(games.flatMap((g) => [ymd(Date.parse(g.kickoff) - 864e5), ymd(Date.parse(g.kickoff))]))];
  const events: unknown[] = [];
  for (const d of days) {
    const r = await fetch(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates=${d}`, { headers: { "User-Agent": "Mozilla/5.0" } });
    if (!r.ok) throw new Error(`ESPN ${r.status} fuer ${d}`);
    events.push(...((await r.json())?.events ?? []));
  }
  const rows = espnFinals({ events } as never, games, new Date().toISOString());
  for (const { game_id, ...x } of rows) await check(db.from("games").update(x).eq("game_id", game_id));
  return rows.length;
}
// Fehler bei ESPN blockieren die Abrechnung nicht (dann wie bisher ueber nflverse nach 5 Std.)
async function finalsSafe() {
  try { return { finals: await syncFinals() }; } catch (e) {
    console.error("ESPN-Endstaende:", (e as Error).message);
    return { finals: 0, espn_error: (e as Error).message };
  }
}

async function oddsApi(path: string, params: Record<string, string>) {
  const q = new URLSearchParams({ apiKey: env("ODDS_API_KEY"), bookmakers: "pinnacle", oddsFormat: "decimal", ...params });
  const r = await fetch(`${ODDS}${path}?${q}`);
  if (!r.ok) throw new Error(`The Odds API ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return { body: await r.json(), remaining: r.headers.get("x-requests-remaining") };
}
const upcoming = () => check(db.from("games").select("game_id,home_team,away_team,kickoff,odds_event_id")
  .gt("kickoff", new Date().toISOString()).lt("kickoff", new Date(Date.now() + 10 * 864e5).toISOString()));

// Hauptmaerkte aller kommenden Spiele (3 Credits)
async function fetchMain() {
  const games = await upcoming();
  const { body, remaining } = await oddsApi("/odds", { markets: "h2h,spreads,totals" });
  const at = new Date().toISOString();
  const rows: unknown[] = [];
  for (const e of body as OddsEvent[]) {
    const g = matchGame(e, games!);
    if (!g || Date.parse(e.commence_time) <= Date.now()) continue;
    rows.push(...oddsRows(e, g.game_id, at));
    await check(db.from("games").update({ odds_event_id: e.id }).eq("game_id", g.game_id));
  }
  if (rows.length) await check(db.from("odds").insert(rows as never));
  return { rows: rows.length, remaining };
}
// Team Totals eines Spiels (1 Credit, wenn Daten geliefert werden).
// alt = danach getrennt die Nachbarlinien fuer Spread und Team Totals (bis zu 2 Credits mehr, nur bei
// manuellem Abruf). Ein Fehler dort wird gemeldet, blockiert aber die Team Totals nicht.
async function fetchTeamTotals(gameId: string, alt = false) {
  const g = await check(db.from("games").select("odds_event_id,kickoff").eq("game_id", gameId).single());
  if (!g?.odds_event_id || Date.parse(g.kickoff) <= Date.now()) return { rows: 0, alt: 0, alt_error: null as string | null, remaining: null as string | null };
  const first = await oddsApi(`/events/${g.odds_event_id}/odds`, { markets: "team_totals" });
  let remaining = first.remaining;
  const rows = oddsRows(first.body as OddsEvent, gameId, new Date().toISOString());
  if (rows.length) await check(db.from("odds").insert(rows as never));
  if (!alt) return { rows: rows.length, alt: 0, alt_error: null, remaining };
  try {
    const second = await oddsApi(`/events/${g.odds_event_id}/odds`, { markets: "alternate_spreads,alternate_team_totals" });
    remaining = second.remaining ?? remaining;
    const main = await check(db.from("odds").select("market,line").eq("game_id", gameId).eq("is_main", true)
      .in("market", ["spread", "tt_home", "tt_away"]).order("fetched_at", { ascending: false }).limit(20));
    const centers: Record<string, number | null | undefined> = {};
    for (const r of main ?? []) if (!(r.market in centers)) centers[r.market] = r.line as number | null;
    const extra = altRows(second.body as OddsEvent, gameId, new Date().toISOString(), centers);
    if (extra.length) await check(db.from("odds").insert(extra as never));
    return { rows: rows.length, alt: extra.length, alt_error: null, remaining };
  } catch (e) {
    return { rows: rows.length, alt: 0, alt_error: (e as Error).message, remaining };
  }
}

async function fetchNews(teams: string[]) {
  let count = 0;
  for (const t of teams) {
    if (!TEAMS[t]) throw new Error("Unbekanntes Team");
    const r = await fetch(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/news?team=${TEAMS[t][1]}`);
    if (!r.ok) throw new Error(`ESPN ${r.status}`);
    const rows = newsRows(t, await r.json());
    if (rows.length) await upsert("news", rows, "team,url");
    count += rows.length;
  }
  return { count };
}

// Schlusslinie: kurz vor Kickoff einmal Pinnacle abrufen, aber nur fuer Spiele, auf die schon eine offene
// Wette erfasst ist. Hauptmaerkte: ein Abruf (3 Credits) fuer den ganzen Kickoff-Slot; Team Totals: 1 Credit
// je Spiel mit Team-Total-Wette. Wurde in den 15 Minuten vor Kickoff schon abgerufen (auch per Knopf), kein neuer Abruf.
const CLOSE_MIN_CREDITS = 20;
async function fetchClosing() {
  const now = Date.now();
  const bets = await check(db.from("bets").select("game_id,market,games!inner(kickoff)").is("result", null)
    .gt("games.kickoff", new Date(now).toISOString()).lte("games.kickoff", new Date(now + 10 * 60e3).toISOString()));
  if (!bets?.length) return null;
  const kick = new Map<string, number>();
  for (const b of bets) kick.set(b.game_id, Date.parse((b.games as unknown as { kickoff: string }).kickoff));
  const fresh = async (gameId: string, markets: string[]) => {
    const { count } = await db.from("odds").select("*", { count: "exact", head: true }).eq("game_id", gameId).eq("is_main", true)
      .in("market", markets).gte("fetched_at", new Date(kick.get(gameId)! - 15 * 60e3).toISOString());
    return (count ?? 0) > 0;
  };
  const out: Record<string, unknown> = { main: 0, team_totals: 0 };
  let remaining: string | null = null;
  const needMain = [];
  for (const id of kick.keys()) if (!await fresh(id, ["spread", "total", "h2h"])) needMain.push(id);
  if (needMain.length) { const m = await fetchMain(); out.main = m.rows; remaining = m.remaining; }
  const ttGames = [...new Set(bets.filter((b) => b.market === "tt_home" || b.market === "tt_away").map((b) => b.game_id))];
  for (const id of ttGames) {
    if (remaining != null && Number(remaining) < CLOSE_MIN_CREDITS) { out.skipped = "wenig Credits"; break; }
    if (await fresh(id, ["tt_home", "tt_away"])) continue;
    const t = await fetchTeamTotals(id, false);
    out.team_totals = (out.team_totals as number) + t.rows;
    remaining = t.remaining ?? remaining;
  }
  if (remaining != null) out.remaining = remaining;
  return out;
}
// Fehler bei der Schlusslinie blockieren Abrechnung und Datenabgleich nicht
async function closingSafe() {
  const log: Record<string, unknown> = {};
  try { const c = await fetchClosing(); if (c) log.closing = c; } catch (e) { log.closing_error = (e as Error).message; }
  try { log.closed = await check(db.rpc("close_bets")); } catch (e) { log.closed_error = (e as Error).message; }
  return log;
}

// Alle 5 Minuten: stuendlich Datenabgleich (Spiele, Ergebnisse, Injuries), jedes Mal ESPN-Endstaende und Abrechnung.
// Quoten automatisch nur fuer die Schlusslinie (siehe fetchClosing), sonst auf Knopfdruck.
async function cron() {
  const now = new Date();
  const log: Record<string, unknown> = {};
  // einmal pro Stunde: Spiele, Ergebnisse, Injuries
  // nflverse aktualisiert alle 5 Minuten: solange ein Spiel kuerzlich angepfiffen wurde und noch keinen
  // Endstand hat, jedes Mal abgleichen, sonst stuendlich
  const { count: waiting } = await db.from("games").select("*", { count: "exact", head: true }).is("home_score", null)
    .lt("kickoff", new Date(now.getTime() - 2 * 3600e3).toISOString()).gt("kickoff", new Date(now.getTime() - 12 * 3600e3).toISOString());
  if (now.getUTCMinutes() < 5 || (waiting ?? 0) > 0) log.sync = await syncNfl(false);
  Object.assign(log, await finalsSafe());
  log.settled = await check(db.rpc("settle_bets"));
  Object.assign(log, await closingSafe());
  return log;
}

async function authorized(req: Request) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer /i, "");
  const { data } = await db.auth.getUser(token);
  if (!data.user) return false;
  const row = await check(db.from("app_users").select("user_id").eq("user_id", data.user.id).maybeSingle());
  return !!row;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const json = (b: unknown, status = 200) => Response.json(b, { status, headers: CORS });
  try {
    const { action, game_id, full } = await req.json();
    const secret = env("CRON_SECRET");
    if (action === "cron") {
      if (!secret || req.headers.get("x-cron-secret") !== secret) return json({ error: "Kein Zugriff" }, 401);
      return json(await cron());
    }
    if (!await authorized(req)) return json({ error: "Kein Zugriff" }, 401);
    if (action === "sync") {
      const r = await syncNfl(!!full);
      const f = await finalsSafe();
      const settled = await check(db.rpc("settle_bets"));
      let closed: unknown = null;
      try { closed = await check(db.rpc("close_bets")); } catch { /* closing-lines.sql noch nicht ausgefuehrt */ }
      return json({ ...r, ...f, settled, closed });
    }
    const g = await check(db.from("games").select("home_team,away_team").eq("game_id", game_id).single());
    if (action === "news") return json(await fetchNews([g!.away_team, g!.home_team]));
    if (action === "odds") {
      // Hauptmaerkte gelten fuer alle Spiele: juenger als 5 Minuten = nicht erneut abrufen (spart Credits)
      const { count } = await db.from("odds").select("*", { count: "exact", head: true })
        .eq("game_id", game_id).eq("market", "spread").gt("fetched_at", new Date(Date.now() - 5 * 60e3).toISOString());
      const main = count ? { rows: 0, remaining: null } : await fetchMain();
      const tt = await fetchTeamTotals(game_id, true);
      return json({ main: main.rows, team_totals: tt.rows, alt: tt.alt, alt_error: tt.alt_error,
        remaining: tt.remaining ?? main.remaining });
    }
    return json({ error: "Unbekannte Aktion" }, 400);
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});

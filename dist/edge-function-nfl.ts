// Edge Function "nfl": holt NFL-Daten, News und Pinnacle-Referenzquoten.
// Secrets: ODDS_API_KEY, CRON_SECRET, ANTHROPIC_API_KEY (nur fuer die KI-Analyse). "Verify JWT" ausschalten, die Pruefung passiert hier.
import { createClient } from "npm:@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk@1.20.0";

// Reine Datenumwandlung ohne Netzwerk (testbar).
export const TEAMS: Record<string, [string, number]> = { // Kuerzel: [Name bei The Odds API, ESPN-ID]
  ARI: ["Arizona Cardinals", 22], ATL: ["Atlanta Falcons", 1], BAL: ["Baltimore Ravens", 33], BUF: ["Buffalo Bills", 2],
  CAR: ["Carolina Panthers", 29], CHI: ["Chicago Bears", 3], CIN: ["Cincinnati Bengals", 4], CLE: ["Cleveland Browns", 5],
  DAL: ["Dallas Cowboys", 6], DEN: ["Denver Broncos", 7], DET: ["Detroit Lions", 8], GB: ["Green Bay Packers", 9],
  HOU: ["Houston Texans", 34], IND: ["Indianapolis Colts", 11], JAX: ["Jacksonville Jaguars", 30], KC: ["Kansas City Chiefs", 12],
  LV: ["Las Vegas Raiders", 13], LAC: ["Los Angeles Chargers", 24], LA: ["Los Angeles Rams", 14], MIA: ["Miami Dolphins", 15],
  MIN: ["Minnesota Vikings", 16], NE: ["New England Patriots", 17], NO: ["New Orleans Saints", 18], NYG: ["New York Giants", 19],
  NYJ: ["New York Jets", 20], PHI: ["Philadelphia Eagles", 21], PIT: ["Pittsburgh Steelers", 23], SF: ["San Francisco 49ers", 25],
  SEA: ["Seattle Seahawks", 26], TB: ["Tampa Bay Buccaneers", 27], TEN: ["Tennessee Titans", 10], WAS: ["Washington Commanders", 28],
};
const OLD: Record<string, string> = { OAK: "LV", SD: "LAC", STL: "LA" };
export const team = (t: string) => OLD[t] ?? t;
const byName = (n: string) => Object.keys(TEAMS).find((k) => TEAMS[k][0] === n);

export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n") { row.push(f.replace(/\r$/, "")); rows.push(row); row = []; f = ""; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const [head, ...rest] = rows;
  return rest.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

const s = (v: string) => (v === "" || v === "NA" ? null : v);
const num = (v: string) => (s(v) === null ? null : Number(v));

// Wettlinien aus nflverse werden absichtlich nicht uebernommen (Blind-Tipp).
export const gameRows = (rows: Record<string, string>[]) => rows.map((r) => ({
  game_id: r.game_id, season: Number(r.season), game_type: r.game_type, week: Number(r.week),
  gameday: r.gameday, gametime: s(r.gametime), away_team: team(r.away_team), home_team: team(r.home_team),
  away_score: num(r.away_score), home_score: num(r.home_score), location: s(r.location),
  div_game: r.div_game === "1", away_coach: s(r.away_coach), home_coach: s(r.home_coach),
}));

export function injuryRows(rows: Record<string, string>[]) {
  const out = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    const key = [r.season, r.week, r.team, r.gsis_id || r.full_name].join("|");
    out.set(key, {
      season: Number(r.season), week: Number(r.week), team: team(r.team), player_id: r.gsis_id || r.full_name,
      player: r.full_name, position: s(r.position), report_status: s(r.report_status),
      injury: s(r.report_primary_injury) ?? s(r.practice_primary_injury), practice_status: s(r.practice_status),
      synced_at: new Date().toISOString(),
    });
  }
  return [...out.values()];
}

type Outcome = { name: string; price: number; point?: number; description?: string };
type Market = { key: string; last_update?: string; outcomes: Outcome[] };
export type OddsEvent = {
  id: string; home_team: string; away_team: string; commence_time: string;
  bookmakers?: { key: string; last_update?: string; markets: Market[] }[];
};
type Game = { game_id: string; home_team: string; away_team: string; kickoff: string };

export const matchGame = (e: OddsEvent, games: Game[]) =>
  games.find((g) => g.home_team === byName(e.home_team) && g.away_team === byName(e.away_team) &&
    Math.abs(Date.parse(g.kickoff) - Date.parse(e.commence_time)) < 36 * 3600e3);

export function oddsRows(e: OddsEvent, gameId: string, fetchedAt: string) {
  const book = e.bookmakers?.find((b) => b.key === "pinnacle");
  const out: Record<string, unknown>[] = [];
  for (const m of book?.markets ?? []) {
    const add = (market: string, line: number | null, a?: Outcome, b?: Outcome) => {
      if (a && b) out.push({ game_id: gameId, market, line, price_a: a.price, price_b: b.price,
        book_updated: m.last_update ?? book!.last_update ?? null, fetched_at: fetchedAt, is_main: true });
    };
    const find = (name: string, desc?: string) =>
      m.outcomes.find((o) => o.name === name && (desc === undefined || o.description === desc));
    if (m.key === "h2h") add("h2h", null, find(e.home_team), find(e.away_team));
    if (m.key === "spreads") { const h = find(e.home_team); add("spread", h?.point ?? null, h, find(e.away_team)); }
    if (m.key === "totals") { const o = find("Over"); add("total", o?.point ?? null, o, find("Under")); }
    if (m.key === "team_totals") {
      for (const [market, t] of [["tt_home", e.home_team], ["tt_away", e.away_team]]) {
        const o = find("Over", t);
        const u = m.outcomes.find((x) => x.name === "Under" && x.description === t && x.point === o?.point);
        add(market, o?.point ?? null, o, u);
      }
    }
  }
  return out;
}

// Alternative Linien (is_main = false): je Markt nur die naechste Linie unter und ueber der Hauptlinie.
// centers: Hauptlinie je Markt (spread = Handicap Heimteam). Viertel-Linien werden ignoriert.
export function altRows(e: OddsEvent, gameId: string, fetchedAt: string, centers: Record<string, number | null | undefined>) {
  const book = e.bookmakers?.find((b) => b.key === "pinnacle");
  const cand: Record<string, Record<string, unknown>[]> = {};
  for (const m of book?.markets ?? []) {
    const add = (market: string, a?: Outcome, b?: Outcome) => {
      const line = a?.point;
      if (!a || !b || line == null || line * 2 !== Math.round(line * 2)) return;
      (cand[market] ??= []).push({ game_id: gameId, market, line, price_a: a.price, price_b: b.price,
        book_updated: m.last_update ?? book!.last_update ?? null, fetched_at: fetchedAt, is_main: false });
    };
    if (m.key === "alternate_spreads") {
      for (const h of m.outcomes.filter((o) => o.name === e.home_team)) {
        add("spread", h, m.outcomes.find((o) => o.name === e.away_team && o.point === -(h.point ?? NaN)));
      }
    }
    if (m.key === "alternate_team_totals") {
      for (const [market, t] of [["tt_home", e.home_team], ["tt_away", e.away_team]]) {
        for (const o of m.outcomes.filter((x) => x.name === "Over" && x.description === t)) {
          add(market, o, m.outcomes.find((x) => x.name === "Under" && x.description === t && x.point === o.point));
        }
      }
    }
  }
  const out: Record<string, unknown>[] = [];
  for (const [market, rows] of Object.entries(cand)) {
    const c = centers[market];
    if (c == null) continue;
    const ln = (r: Record<string, unknown>) => r.line as number;
    const below = rows.filter((r) => ln(r) < c).sort((a, b) => ln(b) - ln(a))[0];
    const above = rows.filter((r) => ln(r) > c).sort((a, b) => ln(a) - ln(b))[0];
    for (const r of [below, above]) if (r) out.push(r);
  }
  return out;
}

const KEYWORDS = /\b(coach(es|ing)?|coordinator|gm|general manager|owner(ship)?|front office|fire[ds]?|hire[ds]?|hiring|resign\w*|interim|president)\b/i;
// deno-lint-ignore no-explicit-any
export const newsRows = (abbr: string, body: any) => {
  const out = new Map<string, Record<string, unknown>>();
  for (const a of body?.articles ?? []) {
    const url = a?.links?.web?.href;
    if (url?.startsWith("https://") && KEYWORDS.test(`${a.headline} ${a.description ?? ""}`)) {
      out.set(url, { team: abbr, url, headline: a.headline, description: a.description ?? null,
        published: a.published ?? null, fetched_at: new Date().toISOString() });
    }
  }
  return [...out.values()];
};

// ESPN-Scoreboard: Endstaende der Spiele, die ESPN als beendet meldet (auch "Final/OT").
// Zuordnung ueber ESPN-Team-ID und Kickoff (hoechstens 36 Std. Abstand). Laufende, verschobene
// und abgesagte Spiele werden ignoriert.
type EspnEvent = {
  date?: string;
  status?: { type?: { completed?: boolean; state?: string; name?: string } };
  competitions?: { competitors?: { homeAway?: string; score?: string; team?: { id?: string } }[] }[];
};
type GameRef = { game_id: string; home_team: string; away_team: string; kickoff: string };
const byEspn = (id?: string) => Object.keys(TEAMS).find((k) => String(TEAMS[k][1]) === String(id));
const score = (v?: string) => (v !== undefined && /^\d+$/.test(String(v).trim()) ? Number(v) : null);

export function espnFinals(body: { events?: EspnEvent[] }, games: GameRef[], at: string) {
  const out: { game_id: string; espn_home_score: number; espn_away_score: number; espn_final_at: string }[] = [];
  for (const e of body?.events ?? []) {
    const t = e.status?.type;
    if (!t?.completed || t.state !== "post" || !/FINAL/.test(t.name ?? "")) continue;
    const c = e.competitions?.[0]?.competitors ?? [];
    const home = c.find((x) => x.homeAway === "home"), away = c.find((x) => x.homeAway === "away");
    const h = byEspn(home?.team?.id), a = byEspn(away?.team?.id);
    const hs = score(home?.score), as = score(away?.score);
    if (!h || !a || hs === null || as === null) continue;
    const near = (g: GameRef) => Math.abs(Date.parse(g.kickoff) - Date.parse(e.date ?? "")) < 36 * 3600e3;
    const same = games.find((g) => g.home_team === h && g.away_team === a && near(g));
    const swapped = same ? undefined : games.find((g) => g.home_team === a && g.away_team === h && near(g));
    const g = same ?? swapped;
    if (!g) continue;
    out.push({ game_id: g.game_id, espn_home_score: same ? hs : as, espn_away_score: same ? as : hs, espn_final_at: at });
  }
  return out;
}

// KI-Analyse der eigenen Wetten (Seite Auswertung). Secret: ANTHROPIC_API_KEY.
// Die reinen Berechnungen (Zeitraeume, Kategorien, Kennzahlen) sind ohne Netzwerk testbar.

export const INSIGHT_MODEL = "claude-opus-5-5";

export type Bet = {
  market: string; side: string; line: number | null; price: number; stake: number;
  result: "win" | "loss" | "push" | null; profit: number | null; placed_at: string; reason?: string | null; source?: string | null;
  fair_line?: number | null; // eigene faire Linie (Billy-Walters-Indikator, nur Spread)
  games: { season: number; week: number; kickoff: string; home_team: string; away_team: string; home_score?: number | null; away_score?: number | null };
};
export type ScopeKind = "week" | "month" | "season" | "all";

const MARKET: Record<string, string> = { h2h: "Moneyline", spread: "Spread", total: "Over/Under", tt_home: "Team Total", tt_away: "Team Total" };
const MONTH = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit" });

// Zeitraum einer Wette: NFL-Woche, Kalendermonat (deutsche Zeit, nach Kickoff), Season oder alles
export function periodKey(kind: ScopeKind, b: Bet) {
  const g = b.games;
  if (kind === "week") return `${g.season}-W${String(g.week).padStart(2, "0")}`;
  if (kind === "month") return MONTH.format(new Date(g.kickoff)).slice(0, 7);
  if (kind === "season") return String(g.season);
  return "all";
}

// Merkmale einer Wette fuer die Aufschluesselung. Neue Merkmale (z. B. spaeter Billy-Walters-Diskrepanz)
// hier ergaenzen; Seite und KI-Analyse nutzen dieselben Namen.
export function facts(b: Bet) {
  const line = b.line == null ? null : Number(b.line), price = Number(b.price);
  const two = b.market === "spread" || b.market === "h2h";
  const role = b.market === "spread" ? (line! < 0 ? "Favorit" : line! > 0 ? "Underdog" : "Pick'em")
    : b.market === "h2h" ? (price < 2 ? "Favorit" : price > 2 ? "Underdog" : "Pick'em") : null;
  const team = b.market === "tt_home" ? b.games.home_team : b.market === "tt_away" ? b.games.away_team
    : b.side === "home" ? b.games.home_team : b.side === "away" ? b.games.away_team : null;
  return {
    markt: MARKET[b.market] ?? b.market,
    rolle: role,
    ort: two ? (b.side === "home" ? "Heim" : "Auswärts") : b.market === "tt_home" ? "Heim" : b.market === "tt_away" ? "Auswärts" : null,
    richtung: b.side === "over" ? "Over" : b.side === "under" ? "Under" : null,
    team,
    quote: price < 1.8 ? "< 1.80" : price < 2 ? "1.80–1.99" : price < 2.2 ? "2.00–2.19" : "≥ 2.20",
    walters: waltersBucket(b),
  };
}

// Billy-Walters-Indikator: Punkte zwischen Buchmacher-Linie und eigener fairer Linie (gleiche Seite), gruppiert wie auf der Seite
export function waltersBucket(b: Bet) {
  if (b.market !== "spread" || b.fair_line == null || b.line == null) return null;
  const p = Number(b.line) - Number(b.fair_line);
  return p < 0 ? "schlechter als faire Linie" : p === 0 ? "0 Pkt" : p <= 1 ? "0.5–1 Pkt" : p <= 2.5 ? "1.5–2.5 Pkt" : p <= 4.5 ? "3–4.5 Pkt" : "≥ 5 Pkt";
}

export function summary(bets: Bet[]) {
  const done = bets.filter((b) => b.result);
  const w = done.filter((b) => b.result === "win").length, l = done.filter((b) => b.result === "loss").length;
  const staked = done.reduce((s, b) => s + Number(b.stake), 0), profit = done.reduce((s, b) => s + Number(b.profit), 0);
  const decided = done.filter((b) => b.result !== "push");
  return {
    n: bets.length, open: bets.length - done.length, w, l, p: done.length - w - l, profit, staked,
    roi: staked ? profit / staked : null,
    units: done.reduce((s, b) => s + Number(b.profit) / Number(b.stake), 0),
    hit: w + l ? w / (w + l) : null,
    // Trefferquote, die bei den gespielten Quoten fuer +/-0 noetig waere
    breakeven: decided.length ? decided.reduce((s, b) => s + 1 / Number(b.price), 0) / decided.length : null,
  };
}

const pct = (x: number | null) => x == null ? "–" : `${(x * 100).toFixed(1)} %`;
const eur = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(2)} €`;
function line(name: string, bets: Bet[]) {
  const s = summary(bets);
  return `${name}: ${s.n} Wetten (${s.open} offen), ${s.w}-${s.l}-${s.p}, Treffer ${pct(s.hit)} (nötig ${pct(s.breakeven)}), Gewinn ${eur(s.profit)}, Yield ${pct(s.roi)}, ${s.units.toFixed(2)} Units`;
}
function breakdown(bets: Bet[]) {
  const out: string[] = [line("Gesamt", bets)];
  const dims = ["markt", "rolle", "ort", "richtung", "quote", "walters"] as const;
  for (const d of dims) {
    const keys = [...new Set(bets.map((b) => facts(b)[d]).filter((x) => x != null))] as string[];
    for (const k of keys.sort()) out.push(line(`${d}=${k}`, bets.filter((b) => facts(b)[d] === k)));
  }
  // Markt x Rolle/Richtung, da Lukas gezielt Spread vs. O/U vergleicht
  for (const m of [...new Set(bets.map((b) => facts(b).markt))].sort()) {
    const mb = bets.filter((b) => facts(b).markt === m);
    for (const d of ["rolle", "ort", "richtung"] as const) {
      const keys = [...new Set(mb.map((b) => facts(b)[d]).filter((x) => x != null))] as string[];
      if (keys.length > 1) for (const k of keys.sort()) out.push(line(`${m} · ${k}`, mb.filter((b) => facts(b)[d] === k)));
    }
  }
  return out.join("\n");
}
const cell = (x: unknown) => String(x ?? "").replace(/[;\r\n]+/g, " ").trim();

export function scopeLabel(kind: ScopeKind, key: string) {
  if (kind === "all") return "Alltime (alle Wetten)";
  if (kind === "season") return `Season ${key}`;
  if (kind === "month") return `Monat ${key}`;
  return `NFL-Woche ${key.replace("-W", ", Woche ")}`;
}

// Eingabe fuer die KI: Zahlen fuer den Zeitraum und alle Zeit, dazu jede abgerechnete Wette als Zeile
export function insightInput(all: Bet[], kind: ScopeKind, key: string) {
  const scope = all.filter((b) => periodKey(kind, b) === key);
  const rows = [...all].sort((a, b) => a.games.kickoff.localeCompare(b.games.kickoff)).map((b) => {
    const f = facts(b), g = b.games;
    return [g.kickoff.slice(0, 10), `${g.season}-W${g.week}`, `${g.away_team}@${g.home_team}`, f.markt, f.team ?? "", b.side,
      b.line ?? "", b.market === "spread" ? b.fair_line ?? "" : "", b.price, b.stake, b.result ?? "offen", b.profit ?? "", f.rolle ?? "", f.ort ?? "",
      g.home_score != null ? `${g.away_score}:${g.home_score}` : "", periodKey(kind, b) === key ? "ja" : "", cell(b.reason)].map(cell).join(";");
  });
  return `Zeitraum im Fokus: ${scopeLabel(kind, key)}

## Kennzahlen im Fokus-Zeitraum
${scope.length ? breakdown(scope) : "Keine Wetten in diesem Zeitraum."}

## Kennzahlen Alltime (zum Vergleich)
${breakdown(all)}

## Alle Wetten (Semikolon-getrennt)
datum;woche;spiel;markt;team;seite;linie;faire_linie;quote;einsatz;ergebnis;gewinn;rolle;ort;endstand;im_fokus;notiz
${rows.join("\n")}`;
}

const SYSTEM = `Du bist ein nüchterner Analyst für NFL-Sportwetten und hilfst Lukas, seine eigenen Wetten auszuwerten.
Lukas wettet bei ps3838 (Pinnacle-Linien), Mindesteinsatz 22 €, Start-Bankroll 2000 €. "Units" = Gewinn geteilt durch Einsatz je Wette.
Linie bei Spread ist aus Sicht der gewetteten Seite (negativ = Favorit). Quoten sind dezimal.
faire_linie = Lukas' eigene Linie für die gewettete Seite (Billy-Walters-Indikator, nur Spread, optional). linie − faire_linie = sein Vorteil in Punkten (z. B. linie −3, faire_linie −9 = 6 Punkte); "walters=..." gruppiert danach. Prüfe, ob größere Differenzen wirklich öfter treffen, und achte auf Key Numbers 3 und 7.

Regeln:
- Schreib auf Deutsch, direkt und konkret, in Markdown mit kurzen Abschnitten. Höchstens etwa 500 Wörter.
- Trenne Signal von Zufall: nenne bei jeder Aussage die Stichprobe (Anzahl Wetten). Unter etwa 50 Wetten je Gruppe ist ein Yield kaum aussagekräftig; sag das klar, statt Muster zu überinterpretieren.
- Vergleiche die Trefferquote immer mit der nötigen Trefferquote bei den gespielten Quoten.
- Erfinde keine Daten. Nutze nur, was in den Wetten steht. Wenn etwas fehlt (z. B. Closing Line, eigene faire Linie), sag, dass es fehlt, und wie Lukas es tracken könnte.
- Gib umsetzbare Vorschläge (z. B. Märkte reduzieren, Einsatzgröße, Linienwahl um Key Numbers 3/7 im Spread, Disziplin), keine allgemeinen Floskeln.
- Kein Druck zu mehr Einsätzen. Weise auf Bankroll-Management hin, wenn die Einsätze im Verhältnis zur Bankroll riskant sind.

Aufbau:
### Kurzfazit
### Was funktioniert
### Was nicht funktioniert
### Konkrete Vorschläge
### Was du zusätzlich tracken solltest`;

export async function analyze(input: string, apiKey: string) {
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY fehlt. Lege das Secret in Supabase an (Edge Functions > Secrets).");
  const client = new Anthropic({ apiKey });
  try {
    const msg = await client.beta.messages.stream({
      model: INSIGHT_MODEL,
      max_tokens: 16000,
      output_config: { effort: "medium" },
      // bei einer Ablehnung durch Sicherheitsfilter uebernimmt automatisch ein anderes Modell
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      messages: [{ role: "user", content: input }],
    }).finalMessage();
    if (msg.stop_reason === "refusal") throw new Error("Die KI hat die Analyse abgelehnt. Bitte später nochmal versuchen.");
    const text = msg.content.map((c) => c.type === "text" ? c.text : "").join("").trim();
    if (!text) throw new Error("Die KI hat keine Antwort geliefert.");
    return { text, model: msg.model };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error("ANTHROPIC_API_KEY ist ungültig. Prüfe das Secret in Supabase.");
    if (e instanceof Anthropic.RateLimitError) throw new Error("Zu viele KI-Anfragen. Bitte in einer Minute nochmal.");
    if (e instanceof Anthropic.APIError) throw new Error(`KI-Fehler ${e.status ?? ""}: ${e.message}`.slice(0, 300));
    throw e;
  }
}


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
  const ymd = (t: number) => new Date(t).toISOString().slice(0, 10).replaceAll("-", "");
  const times = games.map((g) => Date.parse(g.kickoff));
  // ESPN zaehlt Tage nach US-Ostkuestenzeit: einen Tag frueher anfangen
  const r = await fetch(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates=${ymd(Math.min(...times) - 864e5)}-${ymd(Math.max(...times))}&limit=100`);
  if (!r.ok) throw new Error(`ESPN ${r.status}`);
  const rows = espnFinals(await r.json(), games, new Date().toISOString());
  for (const { game_id, ...x } of rows) await check(db.from("games").update(x).eq("game_id", game_id));
  return rows.length;
}
// Fehler bei ESPN blockieren die Abrechnung nicht (dann wie bisher ueber nflverse nach 5 Std.)
async function finalsSafe() {
  try { return { finals: await syncFinals() }; } catch (e) { return { finals: 0, espn_error: (e as Error).message }; }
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

// Alle 5 Minuten: stuendlich Datenabgleich (Spiele, Ergebnisse, Injuries), jedes Mal ESPN-Endstaende und Abrechnung.
// Keine automatischen Quoten-Abrufe mehr (kein CLV): Quoten nur auf Knopfdruck.
async function cron() {
  const now = new Date();
  const log: Record<string, unknown> = {};
  // einmal pro Stunde: Spiele, Ergebnisse, Injuries
  if (now.getUTCMinutes() < 5) log.sync = await syncNfl(false);
  Object.assign(log, await finalsSafe());
  log.settled = await check(db.rpc("settle_bets"));
  return log;
}

// Liefert die User-ID, wenn der Aufrufer angemeldet und freigeschaltet ist
async function authorized(req: Request) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer /i, "");
  const { data } = await db.auth.getUser(token);
  if (!data.user) return null;
  const row = await check(db.from("app_users").select("user_id").eq("user_id", data.user.id).maybeSingle());
  return row ? data.user.id : null;
}

// KI-Analyse fuer einen Zeitraum: liest alle Wetten des Users, fragt Claude, speichert die Antwort
async function insights(userId: string, kind: ScopeKind, key: string) {
  if (!["week", "month", "season", "all"].includes(kind) || typeof key !== "string" || key.length > 20) throw new Error("Ungültiger Zeitraum");
  const bets: Bet[] = [];
  for (let i = 0; ; i += 1000) {
    const page = (await check(db.from("bets").select("*,games(season,week,kickoff,home_team,away_team,home_score,away_score)")
      .eq("user_id", userId).order("id").range(i, i + 999))) ?? [];
    bets.push(...(page as unknown as Bet[]));
    if (page.length < 1000) break;
  }
  if (!bets.some((b) => b.result)) throw new Error("Noch keine abgerechneten Wetten zum Auswerten.");
  const { text, model } = await analyze(insightInput(bets, kind, key), env("ANTHROPIC_API_KEY"));
  const row = await check(db.from("ai_insights").insert({ user_id: userId, scope_kind: kind, scope_key: key, model: model ?? INSIGHT_MODEL,
    content: text, bets_count: bets.length } as never).select("*").single());
  return row;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const json = (b: unknown, status = 200) => Response.json(b, { status, headers: CORS });
  try {
    const body = await req.json();
    const { action, game_id, full } = body;
    const secret = env("CRON_SECRET");
    if (action === "cron") {
      if (!secret || req.headers.get("x-cron-secret") !== secret) return json({ error: "Kein Zugriff" }, 401);
      return json(await cron());
    }
    const userId = await authorized(req);
    if (!userId) return json({ error: "Kein Zugriff" }, 401);
    if (action === "insights") return json(await insights(userId, body.kind, body.key));
    if (action === "sync") {
      const r = await syncNfl(!!full);
      const f = await finalsSafe();
      const settled = await check(db.rpc("settle_bets"));
      return json({ ...r, ...f, settled });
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

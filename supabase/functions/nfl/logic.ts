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
    if (!g || out.some((o) => o.game_id === g.game_id)) continue;
    out.push({ game_id: g.game_id, espn_home_score: same ? hs : as, espn_away_score: same ? as : hs, espn_final_at: at });
  }
  return out;
}

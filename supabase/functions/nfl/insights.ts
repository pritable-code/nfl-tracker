// KI-Analyse der eigenen Wetten (Seite Auswertung). Secret: ANTHROPIC_API_KEY.
// Die reinen Berechnungen (Zeitraeume, Kategorien, Kennzahlen) sind ohne Netzwerk testbar.
import Anthropic from "npm:@anthropic-ai/sdk@1.20.0";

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
  return `Season ${key.slice(0, 4)}, NFL-Woche ${Number(key.slice(6))}`;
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

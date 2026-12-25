#!/usr/bin/env python3
"""Wochendatei für den Briefing-Tab: briefings/<Saison>_<Woche>.json

  python3 tools/briefing.py            Zahlen der laufenden Woche schreiben (Texte bleiben erhalten)
  python3 tools/briefing.py --check    Datei der laufenden Woche prüfen

Zahlen: nflverse (Spielplan, Play-by-Play) und ESPN (Setzplatz, qualifiziert/ausgeschieden).
Der Block "text" pro Spiel (Einsatz, Trainerjobs, Experten, Modelle) kommt von Claude, siehe briefings/README.md.
"""
import csv, gzip, io, json, sys, urllib.request
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "briefings"
NFLVERSE = "https://github.com/nflverse/nflverse-data/releases/download"
STANDINGS = "https://site.api.espn.com/apis/v2/sports/football/nfl/standings?season={}&seasontype=2"
ESPN_TEAM = {"LAR": "LA", "WSH": "WAS"}
CLINCH = {"*": "Platz 1 sicher", "z": "Division gewonnen", "y": "Playoffs sicher", "x": "Playoffs sicher", "e": "ausgeschieden"}


def get(url):
    with urllib.request.urlopen(url, timeout=60) as r:
        return r.read().decode("utf-8")


def rows(url):
    return list(csv.DictReader(io.StringIO(get(url))))


def f(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def current_week(games, today):
    """Früheste Woche mit einem Spiel ab heute (US-Datum) ohne Endstand."""
    todo = [g for g in games if not g["result"] and g["gameday"] >= today]
    if not todo:
        sys.exit("Kein kommendes Spiel gefunden.")
    g = min(todo, key=lambda x: (x["gameday"], int(x["week"])))
    return int(g["season"]), int(g["week"])


def ranks(values, best_high=True):
    order = sorted(values, key=values.get, reverse=best_high)
    return {t: i + 1 for i, t in enumerate(order)}


def team_ranks(season):
    """EPA pro Spielzug als Rang, Abwehr = zugelassene EPA. Pass = alle Dropbacks, Lauf = geplante Läufe."""
    acc = defaultdict(lambda: [0.0, 0])
    with urllib.request.urlopen(f"{NFLVERSE}/pbp/play_by_play_{season}.csv.gz", timeout=120) as resp:
        plays = csv.DictReader(io.TextIOWrapper(gzip.GzipFile(fileobj=resp), "utf-8"))
        for r in plays:
            kind = "Pass" if f(r["pass"]) == 1 else "Rush" if f(r["rush"]) == 1 else None
            if not kind or r["season_type"] != "REG" or r["epa"] in ("", "NA") or not r["posteam"]:
                continue
            for side, team in (("off", r["posteam"]), ("def", r["defteam"])):
                for k in ("", kind):
                    acc[side + k, team][0] += f(r["epa"])
                    acc[side + k, team][1] += 1
    out = defaultdict(dict)
    for key in {k for k, _ in acc}:
        vals = {t: s / n for (k, t), (s, n) in acc.items() if k == key}
        for t, r in ranks(vals, key.startswith("off")).items():
            out[t][key] = r
    return out


def team_results(games):
    out = defaultdict(lambda: {"w": 0, "l": 0, "t": 0, "diff": 0.0, "closeW": 0, "closeL": 0})
    for g in games:
        for team, m in ((g["home_team"], f(g["result"])), (g["away_team"], -f(g["result"]))):
            o = out[team]
            o["w" if m > 0 else "l" if m < 0 else "t"] += 1
            o["diff"] += m
            if 0 < abs(m) <= 8:
                o["closeW" if m > 0 else "closeL"] += 1
    return out


def ratings(games, now):
    """Einfaches Ergebnis-Rating: Punktabstand (max. 24) je Spiel, um Gegnerstärke bereinigt, neuere Spiele zählen mehr."""
    clock = lambda g: int(g["season"]) * 22 + int(g["week"])
    use = [(g["home_team"], g["away_team"], max(-24.0, min(24.0, f(g["result"]))), g["location"] == "Home",
            0.5 ** ((now - clock(g)) / 10)) for g in games if g["result"] and now - 40 < clock(g) < now]
    r, hfa = defaultdict(float), 1.8
    for _ in range(200):
        num, den = defaultdict(float), defaultdict(lambda: 3.0)  # 3 = Zug zum Durchschnitt
        hn, hd = 1.8, 1.0
        for h, a, m, home, w in use:
            e = hfa if home else 0
            num[h] += w * (m - e + r[a]); den[h] += w
            num[a] += w * (r[h] - m + e); den[a] += w
            if home:
                hn += w * (m - r[h] + r[a]); hd += w
        r = defaultdict(float, {t: (r[t] + num[t] / den[t]) / 2 for t in num})
        hfa = hn / hd
    return r, hfa


def standings(season):
    out = {}
    for conf in json.loads(get(STANDINGS.format(season))).get("children", []):
        for e in conf["standings"]["entries"]:
            s = {x["name"]: x.get("displayValue") for x in e["stats"]}
            t = e["team"]["abbreviation"]
            out[ESPN_TEAM.get(t, t)] = {"conf": conf.get("abbreviation"), "seed": int(f(s.get("playoffSeed"))) or None,
                                        "clinch": CLINCH.get(s.get("clincher") or "")}
    return out


def build():
    games = rows(f"{NFLVERSE}/schedules/games.csv")
    today = (datetime.now(timezone.utc) - timedelta(hours=5)).date().isoformat()
    season, week = current_week(games, today)
    path = ROOT / f"{season}_{week}.json"
    old = json.loads(path.read_text("utf-8")) if path.exists() else {"games": {}}
    done = [g for g in games if int(g["season"]) == season and g["game_type"] == "REG" and g["result"]]
    res = team_results(done)
    epa = team_ranks(season)
    try:
        table = standings(season)
    except Exception as e:  # ESPN ist Zusatz, die Datei entsteht auch ohne
        print("ESPN-Tabelle fehlt:", e)
        table = {}
    rate, hfa = ratings(games, season * 22 + week)
    out = {"season": season, "week": week, "updated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
           "text_updated": old.get("text_updated"), "games": {}}
    for g in games:
        if int(g["season"]) != season or int(g["week"]) != week:
            continue
        entry = {}
        for side in ("away", "home"):
            t = g[f"{side}_team"]
            r = res[t]
            n = r["w"] + r["l"] + r["t"]
            entry[side] = {"rest": int(f(g[f"{side}_rest"])) or None, "diff": round(r["diff"] / n, 1) if n else None,
                           "close": f"{r['closeW']}-{r['closeL']}", **epa.get(t, {}), **table.get(t, {})}
        margin = rate[g["home_team"]] - rate[g["away_team"]] + (hfa if g["location"] == "Home" else 0)
        entry["rating"] = -round(margin, 1)
        text = old["games"].get(g["game_id"], {}).get("text")
        if text:
            entry["text"] = text
        out["games"][g["game_id"]] = entry
    ROOT.mkdir(exist_ok=True)
    path.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", "utf-8")
    print(path, len(out["games"]), "Spiele")
    return path


def check(path):
    d, errors = json.loads(path.read_text("utf-8")), []

    def link(where, u):
        if not str(u or "").startswith("https://"):
            errors.append(f"{where}: https-Link fehlt")

    for gid, g in d["games"].items():
        t = g.get("text")
        if not t:
            errors.append(f"{gid}: Text fehlt")
            continue
        away, home = gid.split("_")[2:4]
        if t.get("level") not in ("hoch", "mittel", "niedrig"):
            errors.append(f"{gid}: level muss hoch, mittel oder niedrig sein")
        for k in ("title", "rest"):
            if not t.get(k):
                errors.append(f"{gid}: {k} fehlt")
        for c in t.get("coaches", []):
            if c.get("kind") not in ("Bericht", "Meinung") or not c.get("date"):
                errors.append(f"{gid}: Trainer-Eintrag braucht kind (Bericht/Meinung) und date")
            link(gid, c.get("url"))
        for m in t.get("models", []):
            if not isinstance(m.get("home_line"), (int, float)):
                errors.append(f"{gid}: Modell {m.get('name')} ohne home_line")
            link(gid, m.get("url"))
        for x in t.get("experts", []):
            sc = x.get("score")
            if x.get("side") not in (away, home) or not x.get("name") or not x.get("outlet"):
                errors.append(f"{gid}: Experte {x.get('name')} braucht name, outlet und side ({away} oder {home})")
            if sc is not None and (len(sc) != 2 or (sc[0] > sc[1]) != (x.get("side") == away)):
                errors.append(f"{gid}: Experte {x.get('name')}: score [auswärts, heim] passt nicht zu side")
            link(gid, x.get("url"))
    print("\n".join(errors) or f"{path.name}: in Ordnung")
    return not errors


if __name__ == "__main__":
    if "--check" in sys.argv:
        files = sorted(ROOT.glob("*_*.json"), key=lambda p: tuple(map(int, p.stem.split("_"))))
        sys.exit(0 if files and check(files[-1]) else 1)
    build()

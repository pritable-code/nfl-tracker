# Wochendateien für den Briefing-Tab

Eine Datei pro Woche: `<Saison>_<Woche>.json`, z. B. `2026_16.json`. Der Tracker lädt sie direkt von GitHub Pages.

1. `python3 tools/briefing.py` schreibt die Zahlen (EPA-Ränge, Pause, knappe Spiele, Setzplatz, Ergebnis-Rating). Vorhandene Texte bleiben.
2. Den Block `text` pro Spiel ausfüllen und `text_updated` (UTC) setzen. Texte auf Deutsch, kurz, nur Belegtes.
3. `python3 tools/briefing.py --check` muss „in Ordnung“ melden.

| Feld in `text` | Inhalt |
|---|---|
| `level` | `hoch`, `mittel` oder `niedrig`: Bedeutung des Spiels |
| `title` | Worum es geht, in wenigen Wörtern |
| `away`, `home` | Playoff-Lage: schon sicher oder ausgeschieden, Chancen bei Sieg und Niederlage |
| `rest` | Ob ein Team Spieler schonen könnte |
| `coaches` | Nur wenn es etwas gibt: `team`, `text`, `kind` (`Bericht` mit benannter Quelle, sonst `Meinung`), `source`, `date`, `url` |
| `models` | `name`, `home_line` (Handicap Heimteam, Heimfavorit negativ), `url` |
| `experts` | `name`, `outlet`, `side` (erwarteter Sieger), `score` [auswärts, heim] und/oder `ats` (Tipp gegen den Spread), `url` |
| `sources` | Quellen für die Playoff-Lage: `name`, `url` |

**Keine Quoten oder Linien in `title`, `away`, `home`, `rest`, `coaches`:** Diese Felder sieht man, bevor die eigene faire Linie festgelegt ist. `models` und `experts` erscheinen erst danach.

nfelo zeigt Ratings statt Linien: Heim minus Auswärts plus 1,5 Punkte Heimvorteil, Vorzeichen umdrehen.
Das Repository ist öffentlich: keine Wetten, Einsätze oder persönlichen Daten eintragen.

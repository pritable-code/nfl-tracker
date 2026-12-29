# NFL Paper-Bet-Tracker: Einrichtung

Dauer etwa 30 Minuten, am besten am PC. Menünamen bei Supabase und GitHub können leicht abweichen.

## Dateien
| Datei | Wohin |
|---|---|
| `supabase/schema.sql` | Supabase SQL Editor |
| `dist/edge-function-nfl.ts` | Supabase Edge Function (eine Datei zum Einfügen) |
| `supabase/cron.sql` | Supabase SQL Editor, zuletzt |
| `supabase/manual-bets.sql` | Supabase SQL Editor (eigene Wetten mit eigener Linie und Quote) |
| `supabase/alt-lines.sql` | Supabase SQL Editor, vor dem Deploy der Funktion (Nachbarlinien) |
| `supabase/tracking.sql` | Supabase SQL Editor (Abrechnung ohne CLV, ps3838-Import) |
| `supabase/espn-final.sql` | Supabase SQL Editor, nach `tracking.sql` (Abrechnung direkt nach Spielende) |
| `supabase/auto-settle.sql` | Supabase SQL Editor, nach `espn-final.sql` (nflverse als zweite Quelle) |
| `supabase/edit-bets.sql` | Supabase SQL Editor, nach `schema.sql`, `manual-bets.sql` und `alt-lines.sql` (ohne Blind-Tipp, Mindesteinsatz 22 €, Wetten bearbeiten) |
| `supabase/import-overwrite.sql` | Supabase SQL Editor, nach `schema.sql` und `tracking.sql` (ps3838-Import überschreibt passende Handwetten) |
| `supabase/closing-lines.sql` | Supabase SQL Editor, Reihenfolge egal (Linie bei Kickoff, Linienbewegung) |
| `supabase/briefing.sql` | Supabase SQL Editor, nach `schema.sql` und `walters.sql` (faire Linie aus dem Briefing, genauerer Walters-Indikator) |
| `supabase/paper.sql` | Supabase SQL Editor, nach `briefing.sql` und `closing-lines.sql` (Paper Bets mit eigener Bankroll) |
| `web/index.html` | GitHub-Repository |
| `briefings/` | Wochendateien für den Briefing-Tab, im GitHub-Repository |
| `supabase/functions/nfl/` | Quellcode der Funktion, nur für spätere Änderungen |

Die Serverfunktion heißt bei dir **dynamic-worker**.

## 1. The Odds API
Auf the-odds-api.com den Gratis-Plan wählen. Der Key kommt per E-Mail.

## 2. Supabase-Projekt und Datenbank
1. Neues Projekt anlegen, Region Europa.
2. SQL Editor öffnen, kompletten Inhalt von `schema.sql` einfügen, ausführen.

## 3. Dein Login
1. Authentication > Sign In / Providers: **neue Registrierungen deaktivieren** (Allow new users to sign up: aus).
2. Authentication > Users > Add user: E-Mail und Passwort, "Auto Confirm User" an.
3. User-ID (UID) kopieren und im SQL Editor ausführen:
   `insert into app_users values ('DEINE-USER-ID');`

## 4. Serverfunktion
1. Edge Functions > Deploy a new function > Via Editor. Name `nfl` (bei dir: dynamic-worker, siehe cron.sql und index.html).
2. Inhalt komplett durch `dist/edge-function-nfl.ts` ersetzen, deployen.
3. In den Einstellungen der Funktion **"Verify JWT" ausschalten** (die Funktion prüft selbst).
4. Edge Functions > Secrets anlegen:
   - `ODDS_API_KEY`: dein Key aus Schritt 1
   - `CRON_SECRET`: ein langes Zufallspasswort (nur Buchstaben und Zahlen)

## 5. Web-App
1. In `web/index.html` die Zeilen `SUPABASE_URL` und `SUPABASE_KEY` ausfüllen.
   Beides steht unter Project Settings > API. Nimm den **anon** bzw. **publishable** Key.
   **Niemals den service_role bzw. secret Key.**
2. GitHub: neues Repository (öffentlich, im Gratis-Konto für Pages nötig), `index.html` ins Hauptverzeichnis hochladen.
3. Settings > Pages > Deploy from a branch > `main` / root. Nach wenigen Minuten erscheint die Adresse.

## 6. Daten laden
App öffnen, anmelden, Setup > **Alles seit 1999 laden**.

## 7. Zeitplan (Ergebnisse, Abrechnung)
In `cron.sql` `PROJEKT` und `CRONWERT` ersetzen und im SQL Editor ausführen.
Prüfen nach 10 Minuten: `select status_code, content from net._http_response order by created desc limit 5;` Erwartet: 200.

## 8. Abnahmetest
- [ ] Spiel öffnen: Quoten sind verdeckt
- [ ] Tipp sperren, "Quoten aktualisieren": Moneyline, Spread, Total erscheinen
- [ ] Team Totals: erscheinen sie? Falls nein, "manuell" nutzen
- [ ] Staff & Organisation > "Aktualisieren" ohne Fehlermeldung
- [ ] Bet loggen, unter "Bets" sichtbar
- [ ] Am Tag nach dem Spiel: Ergebnis und Gewinn gefüllt (oder sofort mit "Aktualisieren" im Verlauf)
- [ ] Wetten > ps3838-Import: Export-Datei ablegen, Vorschau prüfen, importieren

## Verhalten, das du kennen solltest
- Eine Bet braucht eine Quote, die höchstens 30 Minuten alt ist.
- Quoten auf Knopfdruck. Einzige Ausnahme: die Linie bei Kickoff (siehe unten), nur für Spiele mit erfasster offener Wette.
- Abrechnung automatisch kurz nach Spielende: sobald ESPN das Spiel als beendet meldet oder nflverse den Endstand hat (nflverse trägt erst nach Spielende ein, frühestens 2,5 Std. nach Kickoff gewertet). Nach Spielen gleicht die Funktion alle 5 Minuten ab. ESPN-Fehler erscheinen in der Meldung von "Aktualisieren".
- ps3838-Import: jede ps3838-Wett-Nr. wird nur einmal übernommen. Passt eine Wette zu einer Handwette (gleiches Spiel, gleicher Markt, gleiche Seite, Linie höchstens 3 Punkte daneben), bekommt die Handwette Linie, Quote, Einsatz und Zeit aus dem Export und wird neu abgerechnet. Die Notiz bleibt. In der Vorschau abschaltbar.
- "Quoten aktualisieren" kostet bis zu 4 Credits. Gratis sind 500 pro Monat; der Rest wird nach dem Abruf angezeigt.
- Bets lassen sich nur vor Kickoff löschen. Tipps sind endgültig.
- Unentschieden bei Moneyline zählt als Push.
- Datenjob und Zeitplan laufen nur, wenn das Supabase-Projekt aktiv ist.
- Sichere deine Bets regelmäßig per CSV-Export.

## Teststand
Getestet: Datenbank (Zugriffsschutz, Abrechnung, ps3838-Import) gegen lokales PostgreSQL mit nachgebildeter Anmeldung; Datenumwandlung mit echten nflverse-Dateien; Typprüfung der Serverfunktion; Oberfläche im Browser in Handybreite mit simuliertem Supabase.

**Nicht getestet:** echtes Supabase, The Odds API (inkl. Pinnacle-Verfügbarkeit im Gratis-Plan), ESPN-News und ESPN-Endstände (Zuordnung mit nachgebauten ESPN-Antworten getestet), GitHub Pages und die Laufzeitgrenzen beim ersten Komplett-Import. Fehlermeldungen einfach hier in den Chat kopieren (ohne Keys).

## Billy-Walters-Indikator
`supabase/walters.sql` einmal im SQL Editor ausführen (wiederholbar, ändert keine bestehende Funktion, Reihenfolge zu den anderen Dateien egal).

- Bei Spread-Wetten trägst du optional **deine faire Linie** für dieselbe Seite ein (beim Erfassen oder später unter Bearbeiten): bis zu welcher Linie du diese Seite noch spielen würdest. Beispiel: Buchmacher BUF −3, du siehst BUF bei −9 = 6 Punkte Vorteil.
- Die App rechnet die Punkte über die Häufigkeit der Endstand-Abstände seit 2015 bei Spielen mit ähnlicher Linie (Key Numbers 3, 7, 10, 14; feste Werte aus `briefing.sql`) in einen Vorteil um: jeder halbe Punkt zählt die halbe Häufigkeit der Zahl, die er berührt.
- Empfehlung: 50 % + Vorteil − Break-even der Quote (1 / Quote). Ab 3 Prozentpunkten 1 Unit, ab 6 2 Units, ab 9 3 Units (Maximum). 1 Unit = 22 € (Setup, „Walters-Unit“).
- Auswertung: Trefferquote, Gewinn und Yield nach Empfehlung und nach Punkte-Unterschied, egal wie viel du wirklich gesetzt hast, plus „Walters-Gewinn“ mit dem empfohlenen Einsatz.
- Für eigene Analysen: View `bets_walters` (eine Zeile pro Spread-Wette mit fairer Linie: points, edge, units, walters_stake, walters_profit).

## Linie bei Kickoff (Schlusslinie)
`supabase/closing-lines.sql` einmal im SQL Editor ausführen, danach `dist/edge-function-nfl.ts` neu in dynamic-worker einfügen und deployen.

- Deine Wette speichert Linie und Quote zum Zeitpunkt der Wette. Kurz vor Kickoff (5 bis 10 Minuten) holt der Tracker einmal die Pinnacle-Linie (gleicher Feed wie PSPS) und vergleicht.
- Bei jeder Wette steht dann z. B. „Bei Kickoff: BUF −2,5 @ 1,90 · −0,5 Pkt.“: grün = du hattest die bessere Linie, rot = die Linie ist zu deinen Gunsten gelaufen, du hättest also besser gewartet.
- Gleiche Linie oder Moneyline: CLV = deine Quote gegen die faire Schlussquote ohne Marge.
- Auswertung: Gruppe „Gegen die Schlusslinie“ (besser / gleich / schlechter) und Durchschnitt unter der Tabelle. Langfristig ist das der verlässlichste Hinweis, ob du wirklich Vorteil hast.
- Credits: nur wenn für ein Spiel im Kickoff-Slot schon eine offene Wette erfasst ist. Hauptmärkte 3 Credits pro Slot (alle Spiele auf einmal), Team Totals 1 Credit pro Spiel mit Team-Total-Wette. Hast du in den 15 Minuten vor Kickoff selbst aktualisiert, wird nichts abgerufen. Etwa 5 Slots pro Woche, also höchstens rund 20 Credits pro Woche. Bei weniger als 20 Credits Rest werden Team Totals übersprungen.
- Wetten, die erst nach Kickoff erfasst oder importiert werden, bekommen nur dann eine Schlusslinie, wenn für dieses Spiel sowieso abgerufen wurde.

## Briefing pro Spiel
`supabase/briefing.sql` einmal im SQL Editor ausführen. Die Serverfunktion muss nicht neu deployt werden.

- Spiele > Spiel antippen > Tab „Briefing“. Zuerst siehst du nur Fakten: Teamstärke, Verletzungen, Wetter, Playoff-Lage, Trainerjobs. Dann legst du deine faire Linie fest, erst danach erscheinen Markt, Preis-Check, Modelle und Experten.
- „Aktualisieren“ oben im Briefing lädt Verletzungen, Wetter und DraftKings-Quoten von ESPN sowie eine neu veröffentlichte Wochendatei, ohne Odds-API-Credits. Quoten bleiben verdeckt, bis deine Linie feststeht. Neue Expertentexte entstehen nur wöchentlich.
- Die Linie ist danach gesperrt. Spread-Wetten auf das Spiel übernehmen sie automatisch, auch beim ps3838-Import, wenn du sie vor der Wette festgelegt hast.
- Kosten: keine Odds-API-Credits. Verletzungen, Wetter und DraftKings-Quoten kommen im Browser von ESPN, Pinnacle-Quoten nur aus schon gespeicherten Abrufen.
- Zahlen und Texte der Woche stehen in `briefings/<Saison>_<Woche>.json`, siehe `briefings/README.md`.
- Der Walters-Indikator zählt für die 3 jetzt 9,1 % statt 14,9 %. Alte Empfehlungen in der Auswertung werden mit den neuen Werten gerechnet und fallen niedriger aus.

## Paper Betting gegen Pinnacle
`supabase/paper.sql` einmal im SQL Editor ausführen. Die Serverfunktion muss nicht neu deployt werden.

- Oben auf „Wetten“ und „Auswertung“ schaltest du zwischen **Paper** und **Echtgeld** um. Beide haben eine eigene Bankroll und eigene Statistik. Alle bisherigen Wetten bleiben Echtgeld.
- Ablauf: Spiel antippen, Startlinie anpassen und Grund wählen, festlegen. Erst dann erscheinen die Quoten, auch im Tab „Quoten“.
- Die Startlinie kommt aus den Endständen der laufenden und der zwei Saisons davor (gleiche Rechnung wie `ratings()` in `tools/briefing.py`). Sie kennt keine Verletzungen und ist kein Wettsignal: Im Test seit 2015 war sie etwas ungenauer als der Spread.
- Verklickt? Vor dem Festlegen kommt eine Rückfrage. Danach geht „Ändern“ bis zum Kickoff, solange keine Paper Bet auf den Spread eingetragen ist. Linien, die erst nach dem Aufdecken festgelegt oder geändert wurden, zählen nicht für „Schlägst du Pinnacle?“.
- Ab 2 Punkten Abstand zu Pinnacle erscheint der Knopf für die Paper Bet, mit der gespeicherten Pinnacle-Quote (höchstens 30 Minuten alt). Eine Paper Bet pro Spiel und Markt, nachträglich nicht änderbar.
- „Schlägst du Pinnacle?“ in der Auswertung: dein Preis gegen den fairen Preis kurz vor Kickoff (ohne Marge). Bei anderer Linie zählen die Punkte dazwischen nach Häufigkeit der Endstand-Abstände. Totals und Team Totals zählen dort nur bei gleicher Linie.
- Credits: „Pinnacle-Linie holen“ lädt den Spread für alle Spiele auf einmal und gilt 30 Minuten. Dazu kommt der Abruf kurz vor Kickoff wie bei echten Wetten (3 Credits pro Kickoff-Slot mit offener Wette).
- Die View `bets_walters` enthält auch Paper Bets.

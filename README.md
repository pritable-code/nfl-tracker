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
| `supabase/edit-bets.sql` | Supabase SQL Editor, nach `schema.sql`, `manual-bets.sql` und `alt-lines.sql` (ohne Blind-Tipp, Mindesteinsatz 22 €, Wetten bearbeiten) |
| `supabase/insights.sql` | Supabase SQL Editor (speichert die KI-Analysen der Auswertung) |
| `supabase/import-overwrite.sql` | Supabase SQL Editor, nach `schema.sql` und `tracking.sql` (ps3838-Import überschreibt passende Handwetten) |
| `web/index.html` | GitHub-Repository |
| `supabase/functions/nfl/` | Quellcode der Funktion, nur für spätere Änderungen |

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

## 7b. KI-Analyse (optional)
Die Seite Auswertung kann deine Wetten von Claude (Anthropic) analysieren lassen.
1. Auf console.anthropic.com anmelden, unter **Billing** etwas Guthaben aufladen (5 $ reichen lange), unter **API Keys** einen Key erstellen und kopieren.
2. Supabase: Edge Functions > Secrets > `ANTHROPIC_API_KEY` mit dem Key anlegen.
3. `supabase/insights.sql` im SQL Editor ausführen.
4. Funktion neu deployen (Inhalt von `dist/edge-function-nfl.ts`).
Eine Analyse kostet meist nur wenige Cent und wird gespeichert, damit du sie später ohne neue Kosten wieder lesen kannst.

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
- Reines Tracking: kein CLV, keine automatischen Quoten-Abrufe. Quoten nur auf Knopfdruck.
- Abrechnung, sobald ESPN das Spiel als beendet meldet (alle 5 Minuten automatisch oder sofort mit "Aktualisieren"). Fällt ESPN aus, wie bisher über nflverse frühestens 5 Stunden nach Kickoff. Nach 5 Stunden zählt der nflverse-Endstand, falls er abweicht.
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
- Die App rechnet die Punkte über die Häufigkeit der Endstand-Abstände seit 2015 (Key Numbers 3, 7, 10, 14) in einen Vorteil um: jeder halbe Punkt zählt die halbe Häufigkeit der Zahl, die er berührt.
- Empfehlung: 50 % + Vorteil − Break-even der Quote (1 / Quote). Ab 3 Prozentpunkten 1 Unit, ab 6 2 Units, ab 9 3 Units (Maximum). 1 Unit = 22 € (Setup, „Walters-Unit“).
- Auswertung: Trefferquote, Gewinn und Yield nach Empfehlung und nach Punkte-Unterschied, egal wie viel du wirklich gesetzt hast, plus „Walters-Gewinn“ mit dem empfohlenen Einsatz.
- Für eigene Analysen: View `bets_walters` (eine Zeile pro Spread-Wette mit fairer Linie: points, edge, units, walters_stake, walters_profit).
- Die KI-Analyse bekommt deine faire Linie mit und wertet nach Punkte-Unterschied aus (dafür die Funktion dynamic-worker neu deployen, nach `walters.sql`).

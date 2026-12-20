# DeathBot-2000 („Gregg the Grim Reaper“)

Discord-Bot für einen **Celebrity-Deathpool**: Jeder Spieler gibt vor der Saison eine Liste von Prominenten ab. Der Bot beobachtet Wikipedia, und stirbt jemand von einer Liste, verkündet er das mit einem bösen Spruch, vergibt Punkte und führt die Rangliste.

Bedient wird er über **Slash-Befehle** im Server (`/help`) und per **Direktnachricht** (Tipps abgeben). Der Präfix (`!`, einstellbar) funktioniert überall als Alternative, z.B. `!liste` in der DM.

---

## Kanäle

| Kanal | Inhalt |
|---|---|
| **Anmeldekanal** (`/announce-season`) | Aufruf für die nächste Saison. Wer ihn sehen kann, darf mitspielen. |
| **Deathpool** (`deathpool-JAHR`) | Treffer: jemand von einer Liste ist gestorben → Spruch, Punkte, Rangliste. Wird zum Jahreswechsel automatisch neu angelegt. |
| **All-Deaths** (optional) | Jeder neue Eintrag auf den Wikipedia-Todeslisten als sachliche Kurzkarte, ohne Pings. Dazu ein Tagesbericht. |
| **Log** (optional) | Eingaben, Änderungen, Fehler mit technischen Details. Keine Scan-Protokolle. |
| **Admin** (optional) | Review-Warteschlange und lange Admin-Zusammenfassungen. Leer = per DM an den Admin. |

---

## Für Spieler

**Mitmachen:** Dem Bot eine **Direktnachricht** schicken, ein Name pro Zeile (oder mit `;` getrennt).

1. Der Bot sucht zu jedem Namen den Wikipedia-Artikel und zeigt die Liste. Bei mehreren Treffern (zwei Personen gleichen Namens) gibt es eine Auswahl.
2. Korrigieren:
   - `entfernen 3` oder mehrere auf einmal: `entfernen 3 12 24`
   - `ändern 3 Neuer Name`
   - falsche Zuordnung: `falsch 3` (zeigt die anderen Kandidaten) oder `link 3 <Wikipedia-Link>`
   - ein Wikipedia-Link allein geht an den Namen, der zum Artikel passt; passt keiner, wird er ein neuer Eintrag
3. `fertig` schließt die Liste ab. `unlock` öffnet sie wieder, solange die Saison nicht begonnen hat.
4. Stirbt jemand von deiner Liste **vor** dem Saisonstart, schreibt dir der Bot. Bei einer offenen Liste entfernt er den Namen und du schickst einfach einen neuen. Bei einer abgeschlossenen Liste: `ersatz <Name>` (oder `ersatz <Wikipedia-Link>`), die Liste bleibt dabei abgeschlossen. Bereits Verstorbene (laut Wikidata) werden gar nicht erst angenommen.
5. Ohne `fertig` zählt die Liste nur, wenn beim Saisonstart alle Namen zugeordnet sind (dann schließt der Bot sie selbst ab). Der Bot erinnert 3 Tage vor dem Start und am Vorabend, auch wer noch gar nichts geschickt hat.

Maximal 50 Namen pro Liste (`MAX_PICKS_PER_PLAYER`).

**Punkte:** `max(1, 100 − Alter zum Saisonstart)`. Jung sterben lohnt sich. Ohne bekanntes Alter (kein Geburtsdatum auf Wikipedia/Wikidata) gibt es 0 Punkte, bis der Admin es mit `/alter` nachträgt.

| Befehl | Was er tut |
|---|---|
| `/scores` | Rangliste mit Treffern; `/scores jahr:2026` zeigt den Endstand einer früheren Saison |
| `/liste` | Deine Liste oder die eines anderen (`user:`) |
| `/celebs` | Alle Prominenten im Pool (lebt/tot, wie oft getippt) |
| `/celeb` | Einen Promi nachschlagen |
| `/players` | Alle Spieler und ihre Punkte |
| `/picks` | Öffnet deine Tipp-Liste per DM |
| `/help` | Hilfe, auch zu einzelnen Befehlen (`/help command:liste`) |

---

## Für den Admin: Saisonablauf

Die neue Saison wird angekündigt, **während die alte noch läuft**.

1. **`/announce-season announce_channel:#kanal`** — legt die nächste Saison an und postet den Aufruf. Die laufende Saison bleibt unberührt. Am 1.11. und 1.12. erinnert der Bot dich, falls du das vergessen hast.
2. Spieler schicken ihre Tipps per DM. **`/tipps`** zeigt, wer fertig ist und welche Tipps noch kein Alter haben; **`/tipps erinnern:true`** schreibt allen Offenen eine DM. 3 Tage vor dem Start und am Vorabend erinnert der Bot zusätzlich jeden mit offenem Entwurf.
3. **`/review`** — neue oder unsichere Zuordnungen bestätigen: richtige Person, anderer Kandidat, URL korrigieren, Alter setzen, „kein Wiki“. Fehlt bei bestätigten Promis das Alter: **`/alter`**.
4. **Jahreswechsel (1.1., 00:00 in `TZ`)** läuft automatisch: Jahresbilanz posten, alte Saison archivieren (Punktestand bleibt als Snapshot), neue Saison aktivieren, neuen Kanal `deathpool-JAHR` anlegen (gleiche Kategorie und Rechte wie der Vorjahreskanal, alle Spieler freigegeben), dauerhaftes Backup schreiben. Wer seine Liste nicht abgeschlossen hat, bekommt eine DM, du eine Übersicht. Von Hand geht das mit **`/new-year activate:true`**.

Stirbt jemand am 31.12. und Wikipedia trägt das erst nach Mitternacht ein, bekommt die **alte** Saison die Punkte (im archivierten Punktestand, mit Hinweis „Nachtrag für Saison …“ auf der Karte).

**Erster Start:** Ist noch kein Deathpool-Kanal verknüpft, fragt der Bot den Admin per Buttons, welcher Kanal es sein soll.

---

## Für den Admin: während der Saison

**Läuft alles?** `/status` (letzter Poll, Zähler, Fehler, Kanäle, Saisons) · `/check` (Wikipedia sofort prüfen) · `/season`

**Etwas ist schiefgelaufen:**

| Situation | Befehl |
|---|---|
| Wikipedia hat jemanden fälschlich für tot erklärt | `/resurrect` — Punkte zurück, Widerruf im Deathpool |
| Falsche Person verknüpft (Namensvetter) | `/relink` — auf den richtigen Artikel umhängen, Picks und Punkte wandern mit |
| Pick soll gar nicht zählen | `/invalidate` (mit `remove_picks:true` auch aus allen Listen) |
| Jemand wird ständig falsch erkannt | `/exclude`, später `/include`; feiner mit `/blacklist` oder `/aka` |
| Tipp hat kein Alter (0 Punkte) | `/alter name:… alter:…` |
| Tod wird nicht erkannt | `/kill` (mit `datum:` für die richtige Saison, z.B. ein am 31.12. übersehener Tod) |
| Falsche All-Deaths-Karte (z.B. Vandalismus) | `/karte-zurueck name:…` — Karte wird durchgestrichen |
| Ankündigung testen | `/simulate url:…` (ohne Datenbank, ohne Pings) |
| Saison pausieren | `/ungo confirm:true`, weiter mit `/go` |

**Punkte von Hand:** `/add-points`, `/set-points`, `/bonus` · **Als Bot posten:** `/admin-post` (Alias `/gregg`)

Nur `ADMIN_ID` (und in der Guild optional `ADMIN_ROLE_ID`) darf Admin-Befehle ausführen. Discord zeigt sie trotzdem allen im Menü an, das lässt sich pro User nicht ausblenden.

---

## Wie der Bot Tode erkennt

1. **Todeskategorie:** Der Wikipedia-Artikel jedes bestätigten Promis bekommt `Category:JJJJ deaths` bzw. `Kategorie:Gestorben JJJJ`.
2. **Todeslisten:** „Deaths in …“ (EN) und „Nekrolog …“ (DE) werden alle 30 Minuten gelesen, nachts komplett.
3. **Vor-Saison-Filter:** Tode vor dem Saisonstart zählen nicht für die neue Saison.
4. **Rücknahme-Fenster:** Verschwindet das Signal innerhalb von `DEATH_CONFIRM_DAYS` (7) Tagen wieder, wird der Treffer zurückgenommen.

**All-Deaths-Karten:**
- **Duplikate:** Jede Person bekommt genau eine Karte. Erkannt wird das über die Wikidata-ID und über Name + Alter der letzten 30 Tage. Das fängt auch den häufigen Fall ab, dass erst ein Bandmitglied ohne eigenen Artikel gemeldet wird und Stunden später sein frisch angelegter Artikel oder eine Weiterleitung auf die Band.
- **Vandalismus-Schutz:** Ein neuer Eintrag wird erst gepostet, wenn er beim nächsten Poll noch auf der Liste steht (`ALL_DEATHS_DELAY_MINUTES`).
- **Rücknahme:** Verschwindet ein geposteter Eintrag innerhalb von `ALL_DEATHS_RETRACT_DAYS` Tagen wieder von den Listen, wird die Karte nachts durchgestrichen.

---

## Backups

- **Jede Nacht (04:00, `TZ`):** ZIP mit Datenbank und `manifest.json` unter `data/backups/`, die letzten 14 bleiben.
- **Saisonstart:** Zusätzliches ZIP unter `data/backups/season-start/`, wird nie gelöscht.
- **Vor jedem Restore und Saisonwechsel** ein Sicherheits-Backup.

**Wiederherstellen:** ZIP nach `data/restore/` legen, dann `/restore list` und `/restore confirm file:NAME.zip`.

---

## Installation (Docker)

1. Discord-App anlegen, **Message Content Intent** aktivieren.
2. Bot mit den Scopes `bot` + `applications.commands` in den Server einladen.
3. `docker-compose.yml` aus dem Repo kopieren und die Werte unter `environment:` ausfüllen (mindestens `TOKEN`, `ADMIN_ID`, `DISCORD_GUILD_ID`).
4. Starten:

```bash
docker compose pull
docker compose up -d
```

Image: `ghcr.io/emil007/deathbot-2000:latest` (wird bei jedem Push auf `main` gebaut, nur wenn die Tests grün sind). Der Container hat einen Healthcheck: Er wird `unhealthy`, wenn der Wiki-Poll länger als drei Intervalle hängt.

### Umgebungsvariablen

| Variable | Bedeutung | Standard |
|---|---|---|
| `TOKEN` | Discord-Bot-Token | **Pflicht** |
| `ADMIN_ID` | Discord-User-ID des Admins | **Pflicht** |
| `DISCORD_GUILD_ID` | Server-ID (der Bot arbeitet nur in diesem Server) | **Pflicht** |
| `PREFIX` | Präfix für Textbefehle | `!` |
| `TZ` | Zeitzone für Jahreswechsel, Crons, „heute“ | `Europe/Vienna` |
| `CHANNEL_DEATHPOOL` | Deathpool-Kanal beim allerersten Start (danach in der DB gespeichert) | leer = Abfrage per Buttons |
| `CHANNEL_ALL_DEATHS` | All-Deaths-Kanal | leer = aus |
| `CHANNEL_ADMIN` | Admin-Kanal | leer = DM |
| `CHANNEL_LOG` | Log-Kanal | leer = aus |
| `ADMIN_ROLE_ID` | Rolle mit Admin-Rechten (nur im Server) | leer |
| `WIKI_POLLER_MINUTES` | Poll-Intervall | `30` |
| `NIGHTLY_FULL_SCRAPE_HOUR` | Stunde des nächtlichen Komplett-Scans | `3` |
| `DAILY_SUMMARY_HOUR` | Stunde des Tagesberichts | `9` |
| `DEATH_CONFIRM_DAYS` | Rücknahme-Fenster für Deathpool-Treffer | `7` |
| `ALL_DEATHS_DELAY_MINUTES` | Wartezeit vor dem Posten einer All-Deaths-Karte (0 = sofort) | `20` |
| `ALL_DEATHS_RETRACT_DAYS` | Zeitraum, in dem verschwundene Karten durchgestrichen werden (0 = aus) | `7` |
| `MAX_PICKS_PER_PLAYER` | Maximale Namen pro Liste | `50` |
| `MIN_PICKS_PER_PLAYER` | Unter dieser Zahl fragt der Bot beim `fertig` nach | `3` |
| `WIKI_DAILY_QUOTA` | Wikipedia-Abfragen pro Spieler und Tag (0 = unbegrenzt) | `200` |
| `USER_AGENT` | User-Agent für Wikipedia (mit Kontakt) | Repo-URL |
| `ALERT_EMOJI` / `ALERT_EMOJI_REPEAT` | Emoji-Banner der Treffer-Meldung | `⚰️` / `3` |
| `PHRASES_BANK` | Eingebaute Sprüche: `new`, `old` oder `custom` | `new` |
| `CUSTOM_PHRASES` | Eigene Sprüche aus `data/custom_phrases.txt`: `no`, `mix`, `only` | `no` |
| `DATA_DIR` | Datenordner im Container | `/app/data` |

---

## Entwicklung

```bash
npm ci
npm test        # alle Tests, garantiert ohne Netzwerk
npm run lint    # ESLint
npm run verify  # alle Module laden, Slash-Befehle bauen
```

Aufbau:

| Ordner | Inhalt |
|---|---|
| `src/index.js` | Start, Discord-Events, Rechteprüfung, Herunterfahren |
| `src/db/` | SQLite-Schema, Migrationen, alle Datenbankzugriffe |
| `src/wiki/` | Wikipedia lesen: Todeslisten, Kategorien, Personen-IDs, Duplikat-Regeln |
| `src/jobs/` | Wiki-Poll, Jahreswechsel, Kanal-Setup, Tagesbericht, gemeinsame Job-Warteschlange |
| `src/discord/` | Ankündigungen, Tipp-Assistent, Review, Befehle (`commands/`) |
| `src/backup/` | Backups und Restore |
| `scripts/` | Wartung: Sprüche erzeugen, Datenbank aufräumen, Selbsttests |

Polls, Jahreswechsel, Restore und das Nacht-Backup laufen über eine gemeinsame Warteschlange (`src/jobs/exclusive.js`) und nie gleichzeitig.

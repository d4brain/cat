# RevierTatzen

GPS-Katzenrevier-Spiel als Node.js-/HTML5-App.

## Neu in Version 1.4.0

- Neue Konten starten mit 100 Coins; jeder Kampfsieger bringt seinem Besitzer 50 Coins.
- Eine Katze kann beliebig viele Reviere halten. Bei einer erfolgreichen Eroberung kommt das Zielrevier hinzu, statt das bisherige zu ersetzen.
- Verliert eine Katze ihr letztes Revier, wird sie serverseitig zum Hauptplatz versetzt.
- Vier Futtersorten besitzen unterschiedliche Preise und Energieeffekte und werden getrennt im Inventar gespeichert.
- Das Kampfsystem bietet fünf sichtbare Phasen, vier Taktiken, Momentum, kritische Treffer, Zielrevierwahl und eine detailliertere Ergebnisanzeige.

## Start unter Windows

1. Node.js 20 oder neuer installieren: https://nodejs.org/
2. `START-WINDOWS.bat` doppelt anklicken.
3. Die App öffnet sich unter `http://localhost:3000`.

Beim ersten Start werden die benötigten Pakete automatisch installiert.

## Start über das Terminal

```bash
npm install
npm start
```

Danach `http://localhost:3000` öffnen.

## Administrator

- Benutzername: `admin`
- Passwort: `dd`

Das vorgegebene Passwort ist absichtlich kurz. Es sollte nach dem ersten Start im Adminbereich geändert werden.

## Daten

- Konten, Katzen, Reviere, Kämpfe und Shopbestand: `data/db.json`
- Katzenbilder: `data/uploads/`
- Komplett-Backup und Wiederherstellung: Adminbereich → ZIP exportieren/importieren

## Abilitys und Power-Items

- Der Ability-Pool liegt in `abilitys.json`.
- Jede neu registrierte Katze erhält vier zufällige, unterschiedliche Abilitys mit Startwert 0.
- Ability-Werte liegen immer zwischen 0 und 100 und entwickeln sich durch Kämpfe.
- Blitzmarker auf der Karte sind Power-Items. Eine eigene Katze kann dorthin teleportiert werden und sammelt den Boost in ihr Inventar ein.
- Ein passender Inventar-Boost wird beim nächsten Kampf automatisch verbraucht. Karten-Items erscheinen nach 15 Minuten erneut.
- Nach dem Teleport bleibt die Katze 30 Sekunden sichtbar an der exakten Item-Position. In dieser Zeit pausiert das automatische Roaming.
- Revierkämpfe bestehen aus Anschleichen, erstem Sprung, Pfotenwirbel, Revierduell und Nervenprobe. Der Server prüft Anreise, Distanz, Hunger, Besitz, Zielrevier, Coins und Kampfsperren.

## Coins und Futtershop

- Das Guthaben wird oben rechts sowie direkt an der Spieluhr angezeigt.
- Käufe und Siegprämien werden atomar auf dem Server geprüft und gespeichert.
- Knusperhappen, Hühnchen-Menü, Lachs-Power und Champion-Festmahl geben unterschiedlich viel Energie.
- Beim Füttern wird die gewünschte vorhandene Sorte ausgewählt; der Server reduziert Bestand und Hunger gemeinsam.

## Katzenposition über die Karte

Beim Hinzufügen einer neuen Katze sieht ein Administrator im Registrierungsformular den Button `Position auf Karte wählen`. Nach dem Klick kann die gewünschte Position direkt auf der Karte markiert werden. Die GPS-Koordinaten werden automatisch in das Katzenformular übernommen. Für normale Benutzer und beim Bearbeiten vorhandener Katzen wird diese Administratorfunktion nicht eingeblendet.

## Straße oder Ort suchen

- In der Kartenansicht kann nach Straße, Hausnummer, PLZ oder Ort gesucht werden. Ein ausgewählter Treffer zentriert die Karte und bleibt als Marker sichtbar.
- Im Formular „Katze registrieren“ übernimmt ein ausgewählter Treffer automatisch die Adresse sowie Breiten- und Längengrad.
- Die Suche wird nur über den Button `Suchen` oder mit Enter ausgelöst. Anfragen laufen über den Node.js-Server, werden zwischengespeichert und auf höchstens eine externe Anfrage pro Sekunde begrenzt.
- Standardmäßig wird OpenStreetMap Nominatim verwendet. Für einen eigenen Geocoding-Dienst können `GEOCODER_BASE_URL` und ein eindeutiger `GEOCODER_USER_AGENT` als Umgebungsvariablen gesetzt werden.

## Karte und Satellitenansicht

- Die Kartenansicht startet beim ersten Öffnen mit einer weltweiten Satelliten-/Luftbildkarte. Damit werden auch Schaffhausen und Orte ausserhalb des bisherigen Ausschnitts zuverlässig angezeigt.
- Unten rechts kann jederzeit zwischen `Karte` und `Satellit` umgeschaltet werden.
- Die zuletzt gewählte Ansicht wird auf dem jeweiligen Gerät gespeichert und beim nächsten Öffnen wieder verwendet.
- Straßenkarte und Luftbild werden über HTTPS geladen und zeigen ihre jeweilige Quellenangabe direkt in der Karte.
- Nach einer Straßen- oder Ortssuche werden Kartengröße und Luftbildkacheln neu berechnet, damit die neue Position auch auf Mobilgeräten vollständig lädt.

## Hungeranzeige auf der Karte

Unter jedem Katzenfoto auf der Karte befindet sich ein kompakter Hungerbalken mit Prozentwert. Grün bedeutet wenig Hunger, Orange mittleren Hunger und Rot starken Hunger. Der Wert wird regelmäßig aus dem serverseitigen Zustand aktualisiert.

Für einen öffentlich erreichbaren Produktivbetrieb sollte zusätzlich `JWT_SECRET` als lange zufällige Umgebungsvariable gesetzt und die App ausschließlich über HTTPS betrieben werden.

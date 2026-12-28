# wohnbot-kriterien

Telegram Mini App zum Bearbeiten der Suchkriterien von wohnbot.
Statische Seite (HTML, CSS, JavaScript), kein Build, keine Daten im Repo.

- Der Bot öffnet die Seite aus dem Privatchat (`/kriterien`) und hängt
  die aktuellen Kriterien gepackt hinter `#k=` an die Adresse. Der Teil
  hinter `#` geht nicht an GitHub.
- „Speichern“ schickt die Kriterien mit `Telegram.WebApp.sendData()` an
  den Bot zurück. wohnbot prüft alles noch einmal und speichert erst dann.
- Die Seite lädt nur das Skript von Telegram nach und sendet sonst nichts
  (Content Security Policy in `index.html`).

Vorschau ohne Telegram: `python3 -m http.server` und die Adresse mit
`#k=…` öffnen (erzeugt `wohnbot.miniapp.encode`); Speichern geht dann
nur als Probe.

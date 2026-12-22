# garmin-mcp-vercel

Frag Claude nach deinen eigenen Garmin-Daten, am Rechner und auf dem Handy. Du betreibst diesen kleinen, nur lesenden MCP-Server in **deinem eigenen** kostenlosen Vercel-Konto. Dein Garmin-Key geht so an keine App und keine KI.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FKriegersein%2Fgarmin-mcp-vercel&env=GARMIN_API_KEY,LOGIN_PASSWORD&envDescription=Dein%20Garmin-Key%20und%20ein%20eigenes%20Passwort%20(mindestens%2016%20Zeichen)&envLink=https%3A%2F%2Fgithub.com%2FKriegersein%2Fgarmin-mcp-vercel%2Fblob%2Fmain%2FREADME.de.md&project-name=garmin-mcp&repository-name=garmin-mcp)

## Einrichten

1. Key erstellen: [Garmin Connect → Personal-API-Schlüssel](https://connect.garmin.com/app/settings/personalApiToken).
2. Oben auf **Deploy** klicken und mit GitHub anmelden. Den Key als `GARMIN_API_KEY` eintragen und ein langes, zufälliges eigenes Passwort als `LOGIN_PASSWORD`.
3. In Claude im Browser einen Custom Connector mit `https://<dein-projekt>.vercel.app/mcp` hinzufügen und mit dem Passwort anmelden. Danach geht es auch in der Handy-App.

**Ein Server pro Person.** Garmin erlaubt den Key nur für Tools, die du für deinen eigenen Gebrauch betreibst, und verbietet die Weitergabe. Betreibe den Server nicht für andere.

## Gut zu wissen

- Garmin-Keys laufen ab. Dann einen neuen erstellen, `GARMIN_API_KEY` in Vercel ersetzen und neu deployen.
- Ein neues `LOGIN_PASSWORD` meldet nach dem nächsten Deploy alle verbundenen Apps ab.
- Verbinden dürfen sich Claude und Apps auf deinem eigenen Rechner. Für andere Apps deren genaue Redirect-URI in `ALLOWED_REDIRECT_URIS` eintragen (mit Komma getrennt).
- Vercel speichert Key und Passwort verschlüsselt und nutzt sie, wenn der Server läuft. Die verbundene KI bekommt die Daten, die sie abfragt.
- Es gibt keine Datenbank. Garmin-Antworten bleiben höchstens 5 Minuten im Arbeitsspeicher.

Kein Angebot von Garmin. Keine medizinische Beratung. MIT-Lizenz.

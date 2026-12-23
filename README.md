# garmin-mcp-vercel

Ask Claude about your own Garmin data, on desktop and phone. You host this small read-only MCP server in **your own** free Vercel account, so your Garmin key is never handed to an app or an AI.

[Deutsche Anleitung](README.de.md)

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FKriegersein%2Fgarmin-mcp-vercel&env=GARMIN_API_KEY,LOGIN_PASSWORD&envDescription=Your%20Garmin%20key%20and%20a%20password%20of%20your%20choice%20(at%20least%2016%20characters)&envLink=https%3A%2F%2Fgithub.com%2FKriegersein%2Fgarmin-mcp-vercel%23setup&project-name=garmin-mcp&repository-name=garmin-mcp)

## Setup

1. Create a key: [Garmin Connect → Personal API key](https://connect.garmin.com/app/settings/personalApiToken).
2. Click **Deploy** above and sign in with GitHub. Enter the key as `GARMIN_API_KEY` and a long random password of your own as `LOGIN_PASSWORD`.
3. In Claude in the browser, add a custom connector with `https://<your-project>.vercel.app/mcp` and log in with that password. It then also works in the phone app.

**One server per person.** Garmin's terms allow the key only for tools you run for your own use, and forbid sharing it. Don't host this for others.

## Good to know

- Garmin keys expire. Create a new one, replace `GARMIN_API_KEY` in Vercel and redeploy.
- Changing `LOGIN_PASSWORD` and redeploying signs out every connected app.
- Claude and apps on your own computer may connect. For other apps, add their exact redirect URI to `ALLOWED_REDIRECT_URIS` (comma-separated).
- Vercel stores the key and password encrypted and uses them when the server runs. The AI you connect receives the data it asks for.
- There is no database. Garmin answers are kept in memory for up to 5 minutes.

## Tools

`garmin_health` (sleep, HRV, stress, Body Battery, steps, weight, VO2max and more), `garmin_activities`, `garmin_activity`, `garmin_settings`.

Apps can read the same data as JSON with the same login: `GET /data/sleep?start=2026-12-01&end=2026-12-07`, `/data/activities`, `/data/activities/<id>`, `/data/settings`.

## Development

`bun install`, `bun run check`, `bun run test` (tests run on Node 24, like Vercel)

Not affiliated with Garmin. Not medical advice. MIT license.

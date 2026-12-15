# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

API (Express 5 + Drizzle + Postgres) over the GTFS feed of Metrofor, the Ceará rail lines. Code comments, test names, README and script output are in Portuguese.

## Commands

```bash
npm run dev                  # tsx watch (port 3000, or PORT)
npm run build && npm start   # tsc -> dist/
npx tsc --noEmit             # type check (there is no linter)
npm test                     # unit tests, database mocked
npm run test:db              # all tests, including *.db.test.ts against DATABASE_URL from .env
npx vitest run src/controller/stopsController.test.ts -t "404"   # single file / test
npx cross-env RUN_DB_TESTS=1 vitest run src/db/queries.db.test.ts # single database test

npm run download:gtfs        # feed zip -> data/gtfs_metrofor/ (the feed is versioned, ~200 kB; commit the diff after a download)
npm run import:gtfs -- --dir data/gtfs_metrofor [--dry-run]
npm run export:sqlite -- --out ../metrofor-gtfs/assets/metrofor.db
npm run export:static-json   # feed .txt + data/reference -> ../frontend-gtfs-metrofor/public/data/*.json (no database; --no-reference for the raw feed)
npm run convert:itdp -- --in <TMA_2025.kml>   # ITDP KML -> data/itdp/*.geojson (cities without GTFS)
npm run validate:reference   # super check: feed stops vs data/reference/*.geojson (station name/position, line shape, order along the line); report only, --strict exits 1
npm run parity               # SQL x static-mode parity: throwaway DB + API on :3002 + frontend `test:parity`; cleans up after (needs a local Postgres in DATABASE_URL)
npm run update:data          # download + import + export to dist/metrofor.db
```

## Git

- Commit messages are in English, short and descriptive, with the prefixes already in the history (`feat:`, `refactor:`, `test:`, `docs:`).
- Separate commits per feature or fix, without being overly granular: trivial tweaks (an icon, a typo) don't need their own commit and can go along with related work.

## Architecture

- **Two consumers of the same data:** the HTTP API, and a SQLite file that the mobile app (`../metrofor-gtfs`) embeds. A change to the data model may need `src/scripts/export-sqlite.ts` (its own DDL and `SCHEMA_VERSION`) as well as the API.
- Everything lives in the Postgres schema `gtfs_metrofor`. Table definitions are in `src/db/schema/`, but most queries are raw SQL through `db.execute` and name the schema explicitly.
- `src/server.ts` builds the app (imported by tests); `src/index.ts` only listens.
- **Import** replaces `calendar`, `stops`, `trips` and `stop_times`, and upserts `routes` keeping `city_id`, which GTFS does not provide. It runs in one transaction and expects the tables to exist. `cities` is not imported.
- `merge-feeds.ts` (metrofor + etufor + arce) is a side script; the current data flow is Metrofor only.
- **Static mode:** `src/static/` builds one JSON per city straight from the GTFS `.txt` files (no Postgres) for the frontend's static data source. `types.ts` and `validate.ts` are copies of the frontend's `src/static/`; keep them in sync and bump `STATIC_SCHEMA_VERSION` when the format changes. Each city's `cityId`, feed and routes are defined once in `src/static/cities.ts` (GTFS has no city); the frontend's counterpart is `src/config/cities.ts`. Plan and contract: `frontend-gtfs-metrofor/docs/static-mode.md`. `src/static/enrich.ts` fixes stop positions and names (display names from the reference; Fortaleza is upper case there, converted to Title Case; `NAME_OVERRIDES` fixes typos of the reference) from that reference and holds `ROUTE_OVERRIDES` (things the feed lacks that were hand-fixed in the DB, e.g. route 1 `routeType` 1), so reimporting the feed no longer loses corrections. Reference GeoJSON from the Metrofor site is in `data/reference/`; `validate:reference` (`src/static/reference.ts`) checks the feed's stops against it: stations are matched by name first, then distance; stops must lie on the line and follow it in order. Reference files are recognised by name prefix (the site's export adds "(3)", "(6)"...); the Fortaleza metro-area stations/lines files are the official dataset (42 stations, 4 lines).

- **Recife** exists only in static mode (no database). `data/gtfs_recife/` is the CBTU rail cut of the Grande Recife feed, rebuilt with `npm run cut:gtfs-recife -- --in <full feed folder>`; the full feed (~250 MB) is not versioned. `export:static-json` builds every feed and, when it has `shapes.txt`, also writes `src/data/<city>-lines.json` in the frontend. Names and colors the feed lacks are in `ROUTE_OVERRIDES` (`enrich.ts`) and `cities.ts`.

- **Cities without GTFS** (ITDP, static only, no timetables): `src/static/itdp.ts` builds the single overview file `public/data/itdp.json` from `data/itdp/*.geojson`, with its own format and `ITDP_SCHEMA_VERSION`. One source per city: a GTFS city is excluded via `itdpName` in `cities.ts`, never merged with ITDP data.

## Things that are easy to get wrong

- GTFS times are `TEXT` and may exceed `24:00:00`; use the helpers in `src/db/queries.ts` rather than casting to `time`.
- "Now" and "today" are computed in SQL in `America/Fortaleza`, independent of the server time zone.
- `calendar_dates` (holidays) is not imported. Trips, stop timetables and travel time filter by `calendar` (`runsOn` in `src/db/queries.ts`); timetables and travel time accept `?date=YYYY-MM-DD` (default: today). The static-mode queries in the frontend mirror this.
- Some stops serve more than one route (stop 56 in Sobral serves routes 4 and 5).
- In a single-table `db.select()`, Drizzle renders column references without the table name. A correlated subquery must spell out `gtfs_metrofor.routes.route_id`.
- Unit tests mock `db.select` (with `selectChain` from `src/test/helpers.ts`) and `db.execute`; `src/test/setup.ts` points `DATABASE_URL` at a dead address. A new query that uses another builder method needs it added to `selectChain`.
- ESM with `NodeNext`: relative imports end in `.js`.

## Deploy

`docker compose up -d --build` runs Postgres and the API on the VPS, bound to localhost behind a reverse proxy (API on 3001, Postgres on 5433 for SSH tunnel access). `.env.example` lists the variables. Data is loaded from the developer machine through the tunnel (see README).

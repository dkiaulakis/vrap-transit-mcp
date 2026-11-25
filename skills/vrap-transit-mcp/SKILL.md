---
name: vrap-transit-mcp
description: Query VRAP Vilnius District transit routes, stops, departures, RC addresses, fares, and contradictions, or perform Bearer-authenticated operator writes (announcements, timetable overrides, site pages, emergency mode, GTFS resync) via MCP 2.0 HTTP or stdio.
---

# VRAP Transit MCP 2.0 Skill

Use this skill to interact with the **SĮ Vilniaus rajono autobusų parkas (VRAP)** transit planner MCP 2.0 server (`vrap-transit-mcp`).

## Endpoints & Transports

- **Stateless Streamable HTTP MCP 2.0:** `https://vrap.mpro.site/mcp` (or local `http://127.0.0.1:8792/mcp`)
  - `POST /mcp` with `Accept: application/json, text/event-stream`
  - `GET /mcp` and `DELETE /mcp` return `405 Method Not Allowed` (stateless mode)
  - DNS-rebinding protected: `Host` and `Origin` must match `localhost`, `127.0.0.1`, `[::1]`, `vrap.mpro.site`, or `VRAP_ALLOWED_HOSTS`
- **Stdio MCP 2.0:** `vrap-mcp` (`node ventures/vrap-transit/bin/vrap-mcp.js`, pre-authorized for local operator stdio)

## Public Read Tools (No Token Required)

| Tool | Purpose | Key Args |
|---|---|---|
| `plan_journey` | Door-to-door / stop-to-stop routing (`depart_at` / `arrive_by`, 0–3 `via` stops) | `from`, `to`, `via?`, `mode?`, `date?`, `timeHm?`, `limit?` |
| `search_stops` | FTS5 stop search (diacritic/ASCII/Cyrillic-insensitive) | `query`, `limit?` |
| `search_addresses` | Unified stops + Registrų Centras addresses (with live RC fallback) | `query`, `limit?` |
| `get_stop_departures` | Upcoming departures at a stop + active overrides | `stopId`, `date?`, `fromTimeHm?`, `limit?` |
| `list_routes` | List VRAP routes & corridors | `corridorSlug?`, `query?` |
| `get_route_details` | Directional stops, active announcements, overrides, legacy charts | `routeId` |
| `list_announcements` | Service disruptions, schedule changes, fare notices | `activeOnly?`, `severity?`, `corridorSlug?`, `routeShortName?`, `limit?` |
| `get_fares_and_passes` | T3-410 tariff rules & monthly pass pricing | `routeFilter?` |
| `get_legacy_page` | Preserved `vrap.lt` non-timetable pages | `slug` |
| `get_data_contradictions` | Legacy `vrap.lt` vs GTFS contradiction ledger & CTO resolutions | `category?` |

## Operator Write Tools (Bearer Auth Required over HTTP)

Set header `Authorization: Bearer $VRAP_MCP_WRITE_TOKEN` for HTTP calls. Every write attempt (allowed or refused) is recorded in `mcp_audit_log`. All writes except `set_emergency_mode` are blocked with `503` when emergency mode is `readonly` or `maintenance`.

| Tool | Purpose | Key Args |
|---|---|---|
| `publish_announcement` | Publish/update sanitized HTML announcement + FTS5 index | `titleLt`, `summaryLt`, `bodyHtmlLt`, `severity`, `affectedRoutes?`, `affectedCorridor?`, `actor?` |
| `upsert_timetable_override` | Layer a non-destructive override over GTFS departures | `routeShortName`, `noteLt`, `stopNamePattern?`, `dayType?`, `oldTimeHm?`, `newTimeHm?`, `actor?` |
| `update_site_page` | Update a preserved site page (HTML sanitized) | `slug`, `titleLt`, `summaryLt`, `bodyHtmlLt`, `translationsJson?`, `actor?` |
| `set_emergency_mode` | Switch `normal` / `readonly` / `maintenance` / `banner` (works during recovery) | `mode`, `bannerText?`, `reason?`, `actor?` |
| `trigger_gtfs_resync` | Inspect sync state (`dryRun=true`) or run safe `ingest-gtfs.mjs` (`dryRun=false`) | `dryRun?`, `actor?` |

## Resources & Prompts

- **Resources (6):** `vrap://agency/info`, `vrap://routes/index`, `vrap://announcements/active`, `vrap://fares/current`, `vrap://contradictions/all`, `vrap://emergency/status`
- **Prompts (4):** `plan_passenger_trip`, `draft_disruption_announcement`, `handle_lost_item_case`, `audit_timetable_change`

## Lost & Found Workflow

1. Read `vrap://agency/info` for live `Europe/Vilnius` phone hours:
   - Dispatch (`+370 5 237 1837`): daily `04:30–09:00`, `17:00–22:45`
   - Office (`+370 5 238 1047`): Mon–Fri `08:00–12:00`, `13:00–17:00`
2. Advise passengers that found items remain with the driver until shift end, then move to **Švenčionių g. 112** depot.
3. Direct passengers to `/lost-found` (`POST /api/lost-found`) to receive a `VRAP-LF-XXXXXX` reference ticket.

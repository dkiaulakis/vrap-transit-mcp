import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

/** Open SQLite database with WAL + security/concurrency pragmas and ensure schema exists. */
export function openDatabase(dbPath) {
  const resolved = path.resolve(dbPath || process.env.VRAP_DB_PATH || './data/vrap.sqlite');
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const db = new Database(resolved);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = NORMAL');
  initSchema(db);
  return db;
}

export function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agencies (
      agency_id TEXT PRIMARY KEY,
      agency_name TEXT NOT NULL,
      agency_url TEXT,
      agency_timezone TEXT,
      agency_lang TEXT,
      agency_phone TEXT,
      agency_email TEXT
    );

    CREATE TABLE IF NOT EXISTS corridors (
      slug TEXT PRIMARY KEY,
      wp_page_id INTEGER,
      title_lt TEXT NOT NULL,
      title_json TEXT NOT NULL,
      route_numbers_json TEXT NOT NULL DEFAULT '[]',
      source_url TEXT NOT NULL,
      raw_notes_lt TEXT
    );

    CREATE TABLE IF NOT EXISTS routes (
      route_id TEXT PRIMARY KEY,
      agency_id TEXT,
      route_short_name TEXT NOT NULL,
      route_long_name TEXT NOT NULL,
      route_type INTEGER DEFAULT 3,
      route_color TEXT DEFAULT '005A4E',
      route_text_color TEXT DEFAULT 'FFFFFF',
      corridor_slug TEXT,
      norm_name TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_routes_short ON routes(route_short_name);
    CREATE INDEX IF NOT EXISTS idx_routes_corridor ON routes(corridor_slug);
    CREATE INDEX IF NOT EXISTS idx_routes_agency ON routes(agency_id);

    CREATE TABLE IF NOT EXISTS stops (
      stop_id TEXT PRIMARY KEY,
      stop_name TEXT NOT NULL,
      norm_name TEXT NOT NULL,
      stop_lat REAL NOT NULL,
      stop_lon REAL NOT NULL,
      stop_desc TEXT,
      stop_url TEXT,
      wheelchair_boarding INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_stops_norm ON stops(norm_name);
    CREATE INDEX IF NOT EXISTS idx_stops_lat_lon ON stops(stop_lat, stop_lon);

    CREATE TABLE IF NOT EXISTS calendar (
      service_id TEXT PRIMARY KEY,
      monday INTEGER NOT NULL,
      tuesday INTEGER NOT NULL,
      wednesday INTEGER NOT NULL,
      thursday INTEGER NOT NULL,
      friday INTEGER NOT NULL,
      saturday INTEGER NOT NULL,
      sunday INTEGER NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS calendar_dates (
      service_id TEXT NOT NULL,
      date TEXT NOT NULL,
      exception_type INTEGER NOT NULL,
      PRIMARY KEY (service_id, date)
    );
    CREATE INDEX IF NOT EXISTS idx_cal_dates_date ON calendar_dates(date);

    CREATE TABLE IF NOT EXISTS trips (
      trip_id TEXT PRIMARY KEY,
      route_id TEXT NOT NULL,
      service_id TEXT NOT NULL,
      trip_short_name TEXT,
      trip_headsign TEXT,
      direction_id INTEGER DEFAULT 0,
      shape_id TEXT,
      wheelchair_accessible INTEGER DEFAULT 0,
      bikes_allowed INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_trips_route ON trips(route_id);
    CREATE INDEX IF NOT EXISTS idx_trips_service ON trips(service_id);

    CREATE TABLE IF NOT EXISTS stop_times (
      trip_id TEXT NOT NULL,
      arrival_sec INTEGER NOT NULL,
      departure_sec INTEGER NOT NULL,
      stop_id TEXT NOT NULL,
      stop_sequence INTEGER NOT NULL,
      pickup_type INTEGER DEFAULT 0,
      drop_off_type INTEGER DEFAULT 0,
      PRIMARY KEY (trip_id, stop_sequence)
    );
    CREATE INDEX IF NOT EXISTS idx_stop_times_stop_dep ON stop_times(stop_id, departure_sec, trip_id);
    CREATE INDEX IF NOT EXISTS idx_stop_times_stop_arr ON stop_times(stop_id, arrival_sec);
    CREATE INDEX IF NOT EXISTS idx_stop_times_trip_seq ON stop_times(trip_id, stop_sequence);

    CREATE TABLE IF NOT EXISTS shapes (
      shape_id TEXT PRIMARY KEY,
      points_json TEXT NOT NULL
    );

    -- All 486 original vrap.lt stop timetable PNG references preserved
    CREATE TABLE IF NOT EXISTS vrap_legacy_charts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      corridor_slug TEXT NOT NULL,
      route_hint TEXT,
      stop_label TEXT NOT NULL,
      norm_label TEXT NOT NULL,
      image_url TEXT NOT NULL UNIQUE,
      matched_stop_id TEXT,
      effective_hint TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_legacy_charts_corridor ON vrap_legacy_charts(corridor_slug);
    CREATE INDEX IF NOT EXISTS idx_legacy_charts_norm ON vrap_legacy_charts(norm_label);

    -- Official Registrų Centras (data.gov.lt) Vilnius District + City settlements/streets/addresses
    CREATE TABLE IF NOT EXISTS rc_addresses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rc_id TEXT UNIQUE,
      kind TEXT NOT NULL, -- 'settlement' | 'street' | 'building'
      label TEXT NOT NULL,
      norm_label TEXT NOT NULL,
      municipality TEXT NOT NULL,
      seniunija TEXT,
      settlement TEXT,
      street TEXT,
      house_nr TEXT,
      postal_code TEXT,
      lat REAL NOT NULL,
      lon REAL NOT NULL,
      nearest_stop_id TEXT,
      nearest_stop_dist_m INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_rc_norm ON rc_addresses(norm_label);
    CREATE INDEX IF NOT EXISTS idx_rc_kind ON rc_addresses(kind);

    -- Official Registrų Centras Legal Entities Register (JAR_IREGISTRUOTI.csv) active Vilnius entities
    CREATE TABLE IF NOT EXISTS jar_entities (
      ja_kodas TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      norm_name TEXT NOT NULL,
      address TEXT NOT NULL,
      norm_address TEXT NOT NULL,
      municipality TEXT NOT NULL,
      street TEXT,
      house_nr TEXT,
      postal_code TEXT,
      lat REAL,
      lon REAL,
      nearest_stop_id TEXT,
      nearest_stop_dist_m INTEGER,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_jar_norm_name ON jar_entities(norm_name);

    -- All 74+ official vrap.lt news/announcements + MCP-published updates
    CREATE TABLE IF NOT EXISTS announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wp_post_id INTEGER UNIQUE,
      slug TEXT NOT NULL UNIQUE,
      published_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      title_lt TEXT NOT NULL,
      summary_lt TEXT NOT NULL,
      body_html_lt TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'info', -- 'disruption' | 'schedule_change' | 'fare' | 'info'
      affected_routes_json TEXT NOT NULL DEFAULT '[]',
      affected_corridor TEXT,
      is_active INTEGER NOT NULL DEFAULT 0,
      effective_from TEXT,
      effective_until TEXT,
      source_url TEXT,
      translations_json TEXT NOT NULL DEFAULT '{}',
      created_by TEXT DEFAULT 'wp-ingest'
    );
    CREATE INDEX IF NOT EXISTS idx_ann_active ON announcements(is_active, published_at DESC);

    -- All real non-timetable vrap.lt pages preserved cleanly
    CREATE TABLE IF NOT EXISTS site_pages (
      slug TEXT PRIMARY KEY,
      wp_page_id INTEGER,
      category TEXT NOT NULL, -- 'fares' | 'contacts' | 'services' | 'governance' | 'about' | 'legal'
      title_lt TEXT NOT NULL,
      summary_lt TEXT NOT NULL,
      body_html_lt TEXT NOT NULL,
      plain_text_lt TEXT NOT NULL,
      attachments_json TEXT NOT NULL DEFAULT '[]',
      translations_json TEXT NOT NULL DEFAULT '{}',
      source_url TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS monthly_passes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      route_label TEXT NOT NULL,
      pass_type TEXT NOT NULL, -- 'workdays' | 'all_days'
      price_full_eur REAL NOT NULL,
      price_50_eur REAL,
      price_80_eur REAL,
      notes_lt TEXT
    );

    CREATE TABLE IF NOT EXISTS tariff_rules (
      code TEXT PRIMARY KEY,
      effective_from TEXT NOT NULL,
      decision_ref TEXT NOT NULL,
      rate_per_km_eur REAL NOT NULL,
      min_suburban_eur REAL NOT NULL,
      city_flat_eur REAL NOT NULL,
      student_no_min INTEGER NOT NULL DEFAULT 1,
      description_lt TEXT NOT NULL
    );

    -- Non-destructive MCP schedule overrides layered over GTFS
    CREATE TABLE IF NOT EXISTS timetable_overrides (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      route_short_name TEXT NOT NULL,
      stop_name_pattern TEXT,
      day_type TEXT NOT NULL DEFAULT 'all', -- 'workday' | 'saturday' | 'sunday' | 'all'
      old_time_hm TEXT,
      new_time_hm TEXT,
      note_lt TEXT NOT NULL,
      note_translations_json TEXT NOT NULL DEFAULT '{}',
      source_post_id INTEGER,
      is_active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL DEFAULT 'system'
    );

    -- Lost & Found passenger intake tickets
    CREATE TABLE IF NOT EXISTS lost_found_tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ref_code TEXT NOT NULL UNIQUE,
      item_category TEXT NOT NULL,
      route_hint TEXT,
      direction_hint TEXT,
      lost_date TEXT NOT NULL,
      lost_time_approx TEXT,
      description TEXT NOT NULL,
      contact_name TEXT,
      contact_phone TEXT,
      contact_email TEXT,
      lang TEXT NOT NULL DEFAULT 'lt',
      status TEXT NOT NULL DEFAULT 'submitted',
      email_status TEXT NOT NULL DEFAULT 'not_configured',
      email_mode TEXT NOT NULL DEFAULT 'record',
      email_recipient TEXT,
      email_message_id TEXT,
      email_sent_at TEXT,
      email_error TEXT,
      payload_hash TEXT,
      client_ip_hash TEXT,
      created_at TEXT NOT NULL
    );

    -- Data/timing contradictions detected & CTO resolution ledger
    CREATE TABLE IF NOT EXISTS data_contradictions (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      vrap_lt_evidence TEXT NOT NULL,
      gtfs_evidence TEXT NOT NULL,
      decision_taken TEXT NOT NULL,
      resolution_status TEXT NOT NULL DEFAULT 'resolved_autonomously',
      detected_at TEXT NOT NULL
    );

    -- Audit metadata (e.g. 51 leftover IT Security theme demo pages excluded from public UI)
    CREATE TABLE IF NOT EXISTS site_audit_meta (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Emergency circuit-breaker state for runtime & MCP operations
    CREATE TABLE IF NOT EXISTS emergency_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      mode TEXT NOT NULL DEFAULT 'normal', -- 'normal' | 'readonly' | 'maintenance' | 'banner'
      banner_text TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT 'system',
      updated_at TEXT NOT NULL
    );
    INSERT OR IGNORE INTO emergency_state (id, mode, banner_text, reason, updated_by, updated_at)
    VALUES (1, 'normal', '', 'initial boot', 'system', datetime('now'));

    CREATE TABLE IF NOT EXISTS sync_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL,
      status TEXT NOT NULL,
      stats_json TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      started_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mcp_audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tool_name TEXT NOT NULL,
      actor TEXT NOT NULL,
      args_summary TEXT NOT NULL,
      outcome TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- FTS5 virtual tables for sub-5ms multilingual & ASCII-folded search
    CREATE VIRTUAL TABLE IF NOT EXISTS stops_fts USING fts5(
      stop_id UNINDEXED,
      stop_name,
      norm_name,
      tokenize='unicode61'
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS rc_addresses_fts USING fts5(
      rc_id UNINDEXED,
      label,
      norm_label,
      tokenize='unicode61'
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS jar_entities_fts USING fts5(
      ja_kodas UNINDEXED,
      name,
      norm_name,
      address,
      tokenize='unicode61'
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS announcements_fts USING fts5(
      slug UNINDEXED,
      title_lt,
      summary_lt,
      affected_routes_json,
      tokenize='unicode61'
    );
  `);

  ensureLostFoundColumns(db);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_lf_payload_hash ON lost_found_tickets(payload_hash, created_at);
    CREATE INDEX IF NOT EXISTS idx_lf_sent_at ON lost_found_tickets(email_sent_at);
  `);
}

/**
 * Idempotently migrate existing SQLite databases to carry Lost & Found email telemetry
 * and duplicate-suppression columns without rebuilding the database file.
 */
export function ensureLostFoundColumns(db) {
  const existing = new Set(
    db
      .prepare('PRAGMA table_info(lost_found_tickets)')
      .all()
      .map((col) => String(col.name || '').toLowerCase())
  );

  const additions = [
    ['email_status', "TEXT NOT NULL DEFAULT 'not_configured'"],
    ['email_mode', "TEXT NOT NULL DEFAULT 'record'"],
    ['email_recipient', 'TEXT'],
    ['email_message_id', 'TEXT'],
    ['email_sent_at', 'TEXT'],
    ['email_error', 'TEXT'],
    ['payload_hash', 'TEXT'],
    ['client_ip_hash', 'TEXT'],
  ];

  for (const [col, def] of additions) {
    if (!existing.has(col)) {
      db.exec(`ALTER TABLE lost_found_tickets ADD COLUMN ${col} ${def}`);
    }
  }
}

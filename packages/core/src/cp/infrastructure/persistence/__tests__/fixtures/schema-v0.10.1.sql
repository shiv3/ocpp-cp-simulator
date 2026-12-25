-- The schema of a database written by v0.10.1 (sqlite_master of that build).
CREATE TABLE schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE watched_scenario_files (
  cp_id        TEXT NOT NULL,
  connector_id INTEGER NOT NULL,
  scenario_id  TEXT NOT NULL,
  path         TEXT NOT NULL,
  PRIMARY KEY (cp_id, connector_id, scenario_id)
);
CREATE TABLE scenarios (
  cp_id        TEXT NOT NULL,
  connector_id INTEGER NOT NULL,
  scenario_id  TEXT NOT NULL,
  name         TEXT NOT NULL,
  enabled      INTEGER NOT NULL,
  updated_at   TEXT NOT NULL,
  definition   TEXT NOT NULL,
  startup_source TEXT,
  PRIMARY KEY (cp_id, connector_id, scenario_id)
);
CREATE INDEX scenarios_by_cp_conn
  ON scenarios (cp_id, connector_id);
CREATE TABLE connector_settings (
  cp_id          TEXT NOT NULL,
  connector_id   INTEGER NOT NULL,
  auto_meter     TEXT,
  auto_traffic   TEXT,
  availability   TEXT,
  soc_meter_sync INTEGER,
  PRIMARY KEY (cp_id, connector_id)
);
CREATE TABLE charging_profiles (
  cp_id               TEXT NOT NULL,
  connector_id        INTEGER NOT NULL,
  charging_profile_id INTEGER NOT NULL,
  stack_level         INTEGER NOT NULL,
  purpose             TEXT NOT NULL,
  profile             TEXT NOT NULL,
  PRIMARY KEY (cp_id, connector_id, charging_profile_id)
);
CREATE TABLE configuration (
  cp_id TEXT NOT NULL,
  key   TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (cp_id, key)
);
CREATE TABLE pending_messages (
  cp_id        TEXT NOT NULL,
  message_id   TEXT NOT NULL,
  action       TEXT NOT NULL,
  connector_id INTEGER,
  payload      TEXT NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  seq          INTEGER,
  PRIMARY KEY (cp_id, message_id)
);
CREATE INDEX pending_by_cp
  ON pending_messages (cp_id, created_at);
CREATE TABLE authorization_cache (
  cp_id        TEXT NOT NULL,
  id_token     TEXT NOT NULL,
  status       TEXT NOT NULL,
  expires_at   TEXT,
  parent_id    TEXT,
  inserted_at  TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (cp_id, id_token)
);
CREATE TABLE kv (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE logs (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  cp_id     TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  level     TEXT NOT NULL,
  log_type  TEXT NOT NULL,
  message   TEXT NOT NULL
);
CREATE INDEX logs_by_cp_ts
  ON logs (cp_id, id);
CREATE TABLE charge_points (
  cp_id          TEXT PRIMARY KEY,
  ws_url         TEXT NOT NULL,
  supervision_urls TEXT,
  url_distribution TEXT,
  id_tags TEXT,
  id_tag_distribution TEXT,
  id_tag_file TEXT,
  connectors     INTEGER NOT NULL,
  vendor         TEXT NOT NULL,
  model          TEXT NOT NULL,
  ocpp_version   TEXT,
  central_system_url TEXT,
  soap_callback_url TEXT,
  soap_path      TEXT,
  security_profile INTEGER,
  authorization_key TEXT,
  cpo_name       TEXT,
  tls_ca_path    TEXT,
  tls_cert_path  TEXT,
  tls_key_path   TEXT,
  basic_auth     TEXT,
  boot_notif     TEXT,
  created_at     TEXT NOT NULL,
  labels         TEXT,
  behaviors      TEXT,
  tx_updated_meter_values INTEGER,
  inbound_validation TEXT,
  capability_profile TEXT,
  transport_options TEXT,
  behavior_params TEXT,
  reservation_authorize_id_tag INTEGER,
  charger_capabilities TEXT
);
CREATE TABLE blueprints (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT,
  definition  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE TABLE fleet_templates (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT,
  definition  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE TABLE charge_point_state (
  cp_id             TEXT PRIMARY KEY,
  desired_connected INTEGER NOT NULL DEFAULT 0,
  updated_at        TEXT NOT NULL
);
CREATE TABLE connector_runtime (
  cp_id                            TEXT NOT NULL,
  connector_id                     INTEGER NOT NULL,
  status                           TEXT NOT NULL,
  availability                     TEXT NOT NULL,
  scheduled_availability           TEXT,
  transaction_json                 TEXT,
  meter_value_wh                   INTEGER NOT NULL DEFAULT 0,
  soc_percent                      REAL,
  soc_awaits_next_transaction      INTEGER,
  last_auto_started_scenario_key   TEXT,
  scenario_position_json           TEXT,
  updated_at                       TEXT NOT NULL,
  PRIMARY KEY (cp_id, connector_id)
);
CREATE TABLE engine_state (
  cp_id      TEXT PRIMARY KEY,
  state_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE scenario_runs (
  seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  cp_id           TEXT NOT NULL,
  run_id          TEXT NOT NULL,
  connector_id    INTEGER NOT NULL,
  scenario_id     TEXT NOT NULL,
  started_at      TEXT NOT NULL,
  ended_at        TEXT NOT NULL,
  execution_state TEXT NOT NULL,
  verdict         TEXT NOT NULL,
  summary_json    TEXT NOT NULL,
  report_json     TEXT NOT NULL,
  UNIQUE (cp_id, run_id)
);
CREATE INDEX scenario_runs_cp_started
  ON scenario_runs (cp_id, started_at);
CREATE INDEX scenario_runs_cp_scenario
  ON scenario_runs (cp_id, scenario_id);
CREATE TABLE charging_sessions (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  cp_id         TEXT NOT NULL,
  session_id    TEXT NOT NULL,
  connector_id  INTEGER NOT NULL,
  started_at    TEXT NOT NULL,
  ended_at      TEXT,
  outcome       TEXT NOT NULL,
  session_json  TEXT NOT NULL,
  UNIQUE (cp_id, session_id)
);
CREATE INDEX charging_sessions_cp_started
  ON charging_sessions (cp_id, started_at);
CREATE TABLE vehicle_profiles (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  body        TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE TABLE certificates (
  cp_id           TEXT NOT NULL,
  seq             INTEGER NOT NULL,
  kind            TEXT NOT NULL,
  certificate_use TEXT NOT NULL,
  body            TEXT NOT NULL,
  installed_at    TEXT NOT NULL,
  PRIMARY KEY (cp_id, seq)
);
CREATE TABLE variable_monitors (
  cp_id       TEXT NOT NULL,
  monitor_id  INTEGER NOT NULL,
  monitor     TEXT NOT NULL,
  triggered   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (cp_id, monitor_id)
);
CREATE INDEX pending_by_cp_seq ON pending_messages (cp_id, seq);
INSERT INTO schema_meta (key, value) VALUES ('version', '31');

-- The tables in flights.duckdb. Used by both collector.py and the app.
CREATE TABLE IF NOT EXISTS aircraft (
  ts_utc TIMESTAMP, hex VARCHAR, flight VARCHAR, lat DOUBLE, lon DOUBLE,
  on_ground BOOLEAN, alt_baro_ft INTEGER, alt_geom_ft INTEGER,
  ground_speed_kt DOUBLE, track_deg DOUBLE, vertical_rate_fpm INTEGER,
  squawk VARCHAR, emergency VARCHAR, category VARCHAR,
  seen_s DOUBLE, seen_pos_s DOUBLE, messages BIGINT, rssi DOUBLE);
CREATE TABLE IF NOT EXISTS stats (
  ts_utc TIMESTAMP, messages BIGINT, tracks INTEGER, signal_db DOUBLE,
  noise_db DOUBLE, peak_signal_db DOUBLE, strong_signals BIGINT,
  gain_db DOUBLE, positions BIGINT, samples_dropped BIGINT, raw JSON);
CREATE TABLE IF NOT EXISTS diagnostics (
  ts_utc TIMESTAMP, line INTEGER, program VARCHAR, message VARCHAR);
CREATE TABLE IF NOT EXISTS receiver (
  ts_utc TIMESTAMP, version VARCHAR, lat DOUBLE, lon DOUBLE);

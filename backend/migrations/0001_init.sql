CREATE TABLE IF NOT EXISTS sessions (
  session_date TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  provider TEXT NOT NULL,
  open_oi INTEGER NOT NULL,
  prev_close REAL NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS raw_ticks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_date TEXT NOT NULL,
  ts_ms INTEGER NOT NULL,
  price_paise INTEGER NOT NULL,
  qty INTEGER NOT NULL,
  side TEXT NOT NULL,
  oi INTEGER NOT NULL,
  best_bid_paise INTEGER NOT NULL,
  best_ask_paise INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_raw_ticks_session_ts ON raw_ticks(session_date, ts_ms);

CREATE TABLE IF NOT EXISTS footprint_bars (
  session_date TEXT NOT NULL,
  bar_ts INTEGER NOT NULL,
  open_paise INTEGER NOT NULL,
  high_paise INTEGER NOT NULL,
  low_paise INTEGER NOT NULL,
  close_paise INTEGER NOT NULL,
  delta INTEGER NOT NULL,
  cvd INTEGER NOT NULL,
  total_vol INTEGER NOT NULL,
  poc_paise INTEGER NOT NULL,
  levels_json TEXT NOT NULL,
  PRIMARY KEY (session_date, bar_ts)
);

CREATE TABLE IF NOT EXISTS dom_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_date TEXT NOT NULL,
  ts_ms INTEGER NOT NULL,
  bids_json TEXT NOT NULL,
  asks_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dom_session_ts ON dom_snapshots(session_date, ts_ms);

CREATE TABLE IF NOT EXISTS historical_candles (
  symbol TEXT NOT NULL,
  session_date TEXT NOT NULL,
  ts_ms INTEGER NOT NULL,
  open_paise INTEGER NOT NULL,
  high_paise INTEGER NOT NULL,
  low_paise INTEGER NOT NULL,
  close_paise INTEGER NOT NULL,
  volume INTEGER NOT NULL,
  PRIMARY KEY (symbol, ts_ms)
);
CREATE INDEX IF NOT EXISTS idx_hist_candles_sym_date ON historical_candles(symbol, session_date, ts_ms);

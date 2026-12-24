use rusqlite::{params, Connection};
use tokio::sync::mpsc;

pub enum PersistItem {
    Session {
        session_date: String,
        symbol: String,
        provider: String,
        open_oi: i64,
        prev_close: f64,
        created_at: i64,
    },
    Tick {
        session_date: String,
        ts_ms: i64,
        price_paise: i64,
        qty: i64,
        side: String,
        oi: i64,
        best_bid_paise: i64,
        best_ask_paise: i64,
    },
    Dom {
        session_date: String,
        ts_ms: i64,
        bids_json: String,
        asks_json: String,
    },
}

pub fn spawn_writer(mut rx: mpsc::Receiver<PersistItem>, path: String) {
    tokio::spawn(async move {
        let mut conn: Option<Connection> = crate::storage::open(&path).ok();
        let mut batch = Vec::with_capacity(512);
        let mut interval = tokio::time::interval(std::time::Duration::from_millis(250));
        loop {
            tokio::select! {
                Some(item) = rx.recv() => {
                    batch.push(item);
                    if batch.len() >= 500 {
                        flush(&mut conn, &mut batch);
                    }
                }
                _ = interval.tick() => flush(&mut conn, &mut batch),
                else => {
                    flush(&mut conn, &mut batch);
                    break;
                }
            }
        }
    });
}

fn flush(conn: &mut Option<Connection>, batch: &mut Vec<PersistItem>) {
    if batch.is_empty() {
        return;
    }
    if let Some(conn) = conn {
        if let Ok(tx) = conn.transaction() {
            for item in batch.drain(..) {
                match item {
                    PersistItem::Session {
                        session_date,
                        symbol,
                        provider,
                        open_oi,
                        prev_close,
                        created_at,
                    } => {
                        let _ = tx.execute(
                            "INSERT INTO sessions (session_date, symbol, provider, open_oi, prev_close, created_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                             ON CONFLICT(session_date) DO UPDATE SET
                               symbol = excluded.symbol,
                               provider = excluded.provider,
                               open_oi = CASE WHEN sessions.open_oi = 0 THEN excluded.open_oi ELSE sessions.open_oi END,
                               prev_close = CASE WHEN sessions.prev_close = 0 THEN excluded.prev_close ELSE sessions.prev_close END",
                            params![session_date, symbol, provider, open_oi, prev_close, created_at],
                        );
                    }
                    PersistItem::Tick {
                        session_date,
                        ts_ms,
                        price_paise,
                        qty,
                        side,
                        oi,
                        best_bid_paise,
                        best_ask_paise,
                    } => {
                        let _ = tx.execute(
                            "INSERT INTO raw_ticks
                               (session_date, ts_ms, price_paise, qty, side, oi, best_bid_paise, best_ask_paise)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                            params![
                                session_date,
                                ts_ms,
                                price_paise,
                                qty,
                                side,
                                oi,
                                best_bid_paise,
                                best_ask_paise
                            ],
                        );
                    }
                    PersistItem::Dom {
                        session_date,
                        ts_ms,
                        bids_json,
                        asks_json,
                    } => {
                        let _ = tx.execute(
                            "INSERT INTO dom_snapshots (session_date, ts_ms, bids_json, asks_json)
                             VALUES (?1, ?2, ?3, ?4)",
                            params![session_date, ts_ms, bids_json, asks_json],
                        );
                    }
                }
            }
            let _ = tx.commit();
        } else {
            batch.clear();
        }
    } else {
        batch.clear();
    }
}

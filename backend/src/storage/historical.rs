use rusqlite::{params, Connection};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HistoricalCandle {
    pub ts_ms: i64,
    pub open_paise: i64,
    pub high_paise: i64,
    pub low_paise: i64,
    pub close_paise: i64,
    pub volume: i64,
}

pub fn save_candles(
    conn: &mut Connection,
    symbol: &str,
    session_date: &str,
    candles: &[HistoricalCandle],
) -> Result<(), String> {
    let tx = conn
        .transaction()
        .map_err(|e| format!("Could not start SQLite transaction: {e}"))?;
    {
        let mut stmt = tx
            .prepare(
                "INSERT INTO historical_candles
                   (symbol, session_date, ts_ms, open_paise, high_paise, low_paise, close_paise, volume)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(symbol, ts_ms) DO UPDATE SET
                   open_paise = excluded.open_paise,
                   high_paise = excluded.high_paise,
                   low_paise = excluded.low_paise,
                   close_paise = excluded.close_paise,
                   volume = excluded.volume",
            )
            .map_err(|e| format!("Could not prepare historical candle insert: {e}"))?;
        for c in candles {
            stmt.execute(params![
                symbol,
                session_date,
                c.ts_ms,
                c.open_paise,
                c.high_paise,
                c.low_paise,
                c.close_paise,
                c.volume
            ])
            .map_err(|e| format!("Could not insert historical candle: {e}"))?;
        }
    }
    tx.commit()
        .map_err(|e| format!("Could not commit historical candles: {e}"))
}

pub fn load_session_candles(
    conn: &Connection,
    symbol: &str,
    session_date: &str,
) -> Result<Vec<HistoricalCandle>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT ts_ms, open_paise, high_paise, low_paise, close_paise, volume
             FROM historical_candles
             WHERE symbol = ?1 AND session_date = ?2
             ORDER BY ts_ms ASC",
        )
        .map_err(|e| format!("Could not prepare historical candle query: {e}"))?;
    let rows = stmt
        .query_map(params![symbol, session_date], |row| {
            Ok(HistoricalCandle {
                ts_ms: row.get(0)?,
                open_paise: row.get(1)?,
                high_paise: row.get(2)?,
                low_paise: row.get(3)?,
                close_paise: row.get(4)?,
                volume: row.get(5)?,
            })
        })
        .map_err(|e| format!("Could not query historical candles: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Could not read historical candle rows: {e}"))
}

pub fn latest_cached_session(
    conn: &Connection,
    symbol: &str,
) -> Result<Option<(String, Vec<HistoricalCandle>)>, String> {
    let date: Option<String> = conn
        .query_row(
            "SELECT session_date FROM historical_candles
             WHERE symbol = ?1
             GROUP BY session_date
             ORDER BY session_date DESC
             LIMIT 1",
            [symbol],
            |row| row.get(0),
        )
        .ok();
    match date {
        Some(session_date) => {
            let candles = load_session_candles(conn, symbol, &session_date)?;
            if candles.is_empty() {
                Ok(None)
            } else {
                Ok(Some((session_date, candles)))
            }
        }
        None => Ok(None),
    }
}

pub fn count_candles_for_date(conn: &Connection, session_date: &str) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM historical_candles WHERE session_date = ?1",
        [session_date],
        |row| row.get::<_, i64>(0),
    )
    .unwrap_or(0)
}

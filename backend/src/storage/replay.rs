use rusqlite::Connection;

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaySession {
    pub session_date: String,
    pub symbol: String,
    pub tick_count: i64,
    pub first_ts: i64,
    pub last_ts: i64,
}

pub fn sessions(conn: &Connection) -> Vec<ReplaySession> {
    let mut stmt = match conn.prepare(
        "SELECT s.session_date, s.symbol,
                COUNT(r.id), COALESCE(MIN(r.ts_ms),0), COALESCE(MAX(r.ts_ms),0)
         FROM sessions s LEFT JOIN raw_ticks r ON r.session_date=s.session_date
         GROUP BY s.session_date, s.symbol ORDER BY s.session_date DESC",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    stmt.query_map([], |row| {
        Ok(ReplaySession {
            session_date: row.get(0)?,
            symbol: row.get(1)?,
            tick_count: row.get(2)?,
            first_ts: row.get(3)?,
            last_ts: row.get(4)?,
        })
    })
    .ok()
    .into_iter()
    .flatten()
    .flatten()
    .collect()
}

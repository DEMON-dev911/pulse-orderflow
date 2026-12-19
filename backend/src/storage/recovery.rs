use crate::engine::OrderFlowState;
use rusqlite::Connection;

pub fn replay_today(conn: &Connection, session_date: &str, state: &mut OrderFlowState) -> usize {
    let mut stmt = match conn.prepare(
        "SELECT ts_ms, price_paise, qty, side, oi, best_bid_paise, best_ask_paise
         FROM raw_ticks WHERE session_date=?1 ORDER BY ts_ms ASC",
    ) {
        Ok(s) => s,
        Err(_) => return 0,
    };
    let rows = stmt.query_map([session_date], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, i64>(4)?,
            row.get::<_, i64>(5)?,
            row.get::<_, i64>(6)?,
        ))
    });
    let mut count = 0;
    if let Ok(rows) = rows {
        for row in rows.flatten() {
            let (ts, price, qty, side, oi, bid, ask) = row;
            let side = if side == "BUY" {
                crate::engine::aggressor::Side::Buy
            } else {
                crate::engine::aggressor::Side::Sell
            };
            let ltp = crate::types::price::PriceTicks(price);
            let _ = (side, ltp, qty);
            state.apply_trade_recovery(
                ts,
                ltp,
                qty,
                oi,
                crate::types::price::PriceTicks(bid),
                crate::types::price::PriceTicks(ask),
                side,
            );
            count += 1;
        }
    }
    count
}

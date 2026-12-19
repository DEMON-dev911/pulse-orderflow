use chrono::{Datelike, Timelike};
use chrono_tz::Asia::Kolkata;

#[derive(Copy, Clone, Debug, Eq, PartialEq, serde::Serialize)]
pub enum MarketState {
    PreOpen,
    Live,
    Closed,
}

pub fn state_at(ts_ms: i64) -> MarketState {
    let dt = chrono::DateTime::from_timestamp_millis(ts_ms)
        .unwrap_or_else(|| chrono::DateTime::UNIX_EPOCH)
        .with_timezone(&Kolkata);
    if matches!(dt.weekday(), chrono::Weekday::Sat | chrono::Weekday::Sun) {
        return MarketState::Closed;
    }
    let minutes = dt.hour() * 60 + dt.minute();
    if (9 * 60..9 * 60 + 8).contains(&minutes) {
        MarketState::PreOpen
    } else if minutes >= 9 * 60 + 15 && minutes <= 15 * 60 + 30 {
        MarketState::Live
    } else {
        MarketState::Closed
    }
}

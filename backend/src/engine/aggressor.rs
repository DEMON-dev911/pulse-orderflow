use crate::types::price::PriceTicks;

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Side {
    Buy,
    Sell,
}

pub struct AggressorTracker {
    pub prev_ltp: Option<PriceTicks>,
    pub prev_total_vol: Option<i64>,
    pub last_side: Side,
    reconnect_pending: bool,
}

impl Default for AggressorTracker {
    fn default() -> Self {
        Self {
            prev_ltp: None,
            prev_total_vol: None,
            last_side: Side::Buy,
            reconnect_pending: false,
        }
    }
}

impl AggressorTracker {
    pub fn classify(
        &mut self,
        ltp: PriceTicks,
        bid: PriceTicks,
        ask: PriceTicks,
        curr_total_vol: i64,
        last_traded_qty: Option<i64>,
    ) -> (Side, i64) {
        let reconnect_drop = self
            .prev_total_vol
            .is_some_and(|prev| curr_total_vol < prev);
        let tick_vol = if reconnect_drop {
            self.reconnect_pending = true;
            0
        } else if self.reconnect_pending {
            self.reconnect_pending = false;
            0
        } else {
            match (last_traded_qty, self.prev_total_vol) {
                (Some(qty), _) if qty > 0 => qty,
                (_, Some(prev)) if curr_total_vol >= prev => curr_total_vol - prev,
                (_, _) => 0,
            }
        };
        self.prev_total_vol = Some(curr_total_vol);

        let side = if ltp.0 >= ask.0 {
            Side::Buy
        } else if ltp.0 <= bid.0 {
            Side::Sell
        } else if let Some(prev) = self.prev_ltp {
            if ltp.0 > prev.0 {
                Side::Buy
            } else if ltp.0 < prev.0 {
                Side::Sell
            } else {
                self.last_side
            }
        } else {
            self.last_side
        };
        self.prev_ltp = Some(ltp);
        self.last_side = side;
        (side, tick_vol)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quote_and_tick_rules() {
        let mut t = AggressorTracker::default();
        let bid = PriceTicks(2452300);
        let ask = PriceTicks(2452400);
        assert_eq!(
            t.classify(PriceTicks(2452400), bid, ask, 100, Some(12)).0,
            Side::Buy
        );
        assert_eq!(
            t.classify(PriceTicks(2452300), bid, ask, 112, Some(8)).0,
            Side::Sell
        );
        assert_eq!(
            t.classify(PriceTicks(2452350), bid, ask, 120, Some(7)).0,
            Side::Buy
        );
    }

    #[test]
    fn reconnect_drop_and_zero_volume_are_safe() {
        let mut t = AggressorTracker::default();
        t.prev_total_vol = Some(500);
        assert_eq!(
            t.classify(PriceTicks(100), PriceTicks(99), PriceTicks(101), 100, None)
                .1,
            0
        );
        assert_eq!(
            t.classify(
                PriceTicks(100),
                PriceTicks(99),
                PriceTicks(101),
                500,
                Some(0)
            )
            .1,
            0
        );
    }
}

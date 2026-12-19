use crate::types::price::PriceTicks;
use std::collections::BTreeMap;

#[derive(Copy, Clone, Debug, Default)]
pub struct ProfileLevel {
    pub buy_vol: i64,
    pub sell_vol: i64,
}

impl ProfileLevel {
    pub fn total(self) -> i64 {
        self.buy_vol + self.sell_vol
    }
}

pub struct VolumeProfile {
    pub levels: BTreeMap<PriceTicks, ProfileLevel>,
    pub cum_pv: i128,
    pub cum_vol: i128,
}

impl Default for VolumeProfile {
    fn default() -> Self {
        Self {
            levels: BTreeMap::new(),
            cum_pv: 0,
            cum_vol: 0,
        }
    }
}

impl VolumeProfile {
    pub fn add(&mut self, price: PriceTicks, qty: i64, buy: bool) {
        let bucket = price.bucket(100);
        let level = self.levels.entry(bucket).or_default();
        if buy {
            level.buy_vol += qty;
        } else {
            level.sell_vol += qty;
        }
        self.cum_pv += (bucket.0 as i128) * (qty as i128);
        self.cum_vol += qty as i128;
    }
    pub fn poc(&self) -> Option<PriceTicks> {
        self.levels
            .iter()
            .max_by_key(|(_, v)| v.total())
            .map(|(p, _)| *p)
    }
    pub fn value_area(&self) -> Option<(PriceTicks, PriceTicks, PriceTicks)> {
        if self.levels.is_empty() {
            return None;
        }
        let prices: Vec<_> = self.levels.keys().copied().collect();
        let poc = self.poc()?;
        let poc_idx = prices.iter().position(|p| *p == poc)?;
        let mut va_vol = self.levels[&poc].total();
        let mut low_idx = poc_idx;
        let mut high_idx = poc_idx;
        let total: i64 = self.levels.values().map(|v| v.total()).sum();
        let target = (total as f64 * 0.70).ceil() as i64;
        while va_vol < target {
            let next_high = if high_idx + 1 < prices.len() {
                Some(self.levels[&prices[high_idx + 1]].total())
            } else {
                None
            };
            let next_low = if low_idx > 0 {
                Some(self.levels[&prices[low_idx - 1]].total())
            } else {
                None
            };
            match (next_high, next_low) {
                (Some(h), Some(l)) if h >= l => {
                    high_idx += 1;
                    va_vol += h;
                }
                (Some(_), Some(l)) => {
                    low_idx -= 1;
                    va_vol += l;
                }
                (Some(h), None) => {
                    high_idx += 1;
                    va_vol += h;
                }
                (None, Some(l)) => {
                    low_idx -= 1;
                    va_vol += l;
                }
                (None, None) => break,
            }
        }
        Some((prices[low_idx], prices[poc_idx], prices[high_idx]))
    }
    pub fn vwap(&self) -> Option<PriceTicks> {
        if self.cum_vol <= 0 {
            None
        } else {
            Some(PriceTicks((self.cum_pv / self.cum_vol) as i64))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_value_area_and_vwap() {
        let mut p = VolumeProfile::default();
        p.add(PriceTicks(10000), 30, true);
        p.add(PriceTicks(10100), 50, false);
        p.add(PriceTicks(10200), 20, true);
        assert_eq!(p.poc(), Some(PriceTicks(10100)));
        assert_eq!(
            p.value_area(),
            Some((PriceTicks(10000), PriceTicks(10100), PriceTicks(10100)))
        );
        assert_eq!(p.vwap(), Some(PriceTicks(10090)));
    }
}

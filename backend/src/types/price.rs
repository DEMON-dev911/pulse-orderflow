#[derive(
    Copy, Clone, Eq, PartialEq, Ord, PartialOrd, Hash, Debug, serde::Serialize, serde::Deserialize,
)]
pub struct PriceTicks(pub i64);

impl PriceTicks {
    pub fn from_f64(value: f64) -> Self {
        Self((value * 100.0).round() as i64)
    }

    pub fn bucket(self, step_paise: i64) -> Self {
        Self((self.0 / step_paise) * step_paise)
    }

    pub fn to_f64(self) -> f64 {
        self.0 as f64 / 100.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paise_and_bucketing_are_exact() {
        let p = PriceTicks::from_f64(24523.45);
        assert_eq!(p.0, 2452345);
        assert_eq!(p.bucket(100).0, 2452300);
        assert_eq!(p.bucket(200).0, 2452200);
        assert_eq!(p.bucket(500).0, 2452000);
    }
}

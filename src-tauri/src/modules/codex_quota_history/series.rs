//! 将按时间升序的本机采样汇成显示点和消耗统计。这里不访问 SQLite 或客户端。
use super::MINUTE;
use serde::Serialize;

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct QuotaHistoryPoint {
    observed_at: i64,
    bucket_start: i64,
    pub(super) short_remaining: Option<i32>,
    weekly_remaining: Option<i32>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QuotaHistory {
    pub(super) points: Vec<QuotaHistoryPoint>,
    short_consumed: Option<i64>,
    weekly_consumed: Option<i64>,
    interval_minutes: i64,
}

impl QuotaHistory {
    pub(super) fn empty(interval_minutes: i64) -> Self {
        Self {
            interval_minutes,
            ..Self::default()
        }
    }
}

#[derive(Default)]
struct QuotaConsumption {
    previous: Option<i32>,
    total: Option<i64>,
}

impl QuotaConsumption {
    fn observe(&mut self, remaining: Option<i32>) {
        // 补量不抵消先前消耗，缺失值会中断比较，两种窗口分别统计。
        if let (Some(previous), Some(current)) = (self.previous, remaining) {
            let decrease = i64::from(previous) - i64::from(current);
            *self.total.get_or_insert(0) += decrease.max(0);
        }
        self.previous = remaining;
    }
}

pub(super) struct HistorySeries {
    from: i64,
    interval: i64,
    points: Vec<QuotaHistoryPoint>,
    short: QuotaConsumption,
    weekly: QuotaConsumption,
}

impl HistorySeries {
    pub(super) fn new(from: i64, interval: i64) -> Self {
        Self {
            from,
            interval,
            points: Vec::new(),
            short: QuotaConsumption::default(),
            weekly: QuotaConsumption::default(),
        }
    }

    pub(super) fn observe(
        &mut self,
        observed_at: i64,
        short_remaining: Option<i32>,
        weekly_remaining: Option<i32>,
    ) {
        // 先统计每次实际下降，再仅保留同一时间段的最后一点供曲线展示。
        self.short.observe(short_remaining);
        self.weekly.observe(weekly_remaining);
        let bucket_start = self.from + (observed_at - self.from) / self.interval * self.interval;
        let point = QuotaHistoryPoint {
            observed_at,
            bucket_start,
            short_remaining,
            weekly_remaining,
        };
        if let Some(previous) = self
            .points
            .last_mut()
            .filter(|p| p.bucket_start == bucket_start)
        {
            *previous = point;
        } else {
            self.points.push(point);
        }
    }

    pub(super) fn finish(self) -> QuotaHistory {
        QuotaHistory {
            points: self.points,
            short_consumed: self.short.total,
            weekly_consumed: self.weekly.total,
            interval_minutes: self.interval / MINUTE,
        }
    }
}

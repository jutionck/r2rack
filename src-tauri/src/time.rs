//! UTC calendar helpers (no time zone crate needed).

use std::time::{SystemTime, UNIX_EPOCH};

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Civil (UTC) date-time from epoch millis: (year, month, day, hour, minute, second).
pub fn civil(ms: i64) -> (i64, u32, u32, u32, u32, u32) {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y, m, d, (sod / 3600) as u32, (sod % 3600 / 60) as u32, (sod % 60) as u32)
}

/// RFC 3339 timestamp in UTC, e.g. `2026-12-07T09:30:00Z`.
pub fn iso(ms: i64) -> String {
    let (y, mo, d, h, mi, s) = civil(ms);
    format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}Z")
}

/// Midnight UTC on the first day of the month that contains `ms`.
pub fn month_start_iso(ms: i64) -> String {
    let (y, mo, ..) = civil(ms);
    format!("{y:04}-{mo:02}-01T00:00:00Z")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_dates() {
        assert_eq!(civil(0), (1970, 1, 1, 0, 0, 0));
        // 2024-02-29T13:45:30Z
        assert_eq!(civil(1_709_214_330_000), (2024, 2, 29, 13, 45, 30));
        // 2000-03-01T00:00:00Z
        assert_eq!(civil(951_868_800_000), (2000, 3, 1, 0, 0, 0));
    }

    #[test]
    fn iso_formats() {
        assert_eq!(iso(1_709_214_330_000), "2024-02-29T13:45:30Z");
        assert_eq!(month_start_iso(1_709_214_330_000), "2024-02-01T00:00:00Z");
    }
}

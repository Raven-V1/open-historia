//! Every limit in one place, and which older copies to keep.

pub const MAX_FILE_BYTES: u64 = 40 * 1024 * 1024;
pub const MAX_TOTAL_BYTES: u64 = 5 * 1024 * 1024 * 1024;
pub const MAX_UPLOADS_A_DAY: u32 = 200;
pub const MAX_META_BYTES: usize = 8 * 1024;

const KEEP_NEWEST: usize = 10;
const KEEP_DAYS: usize = 7;

/// Given a game's copies as (revision, saved_at), newest first, returns the
/// revisions to delete. Kept: the newest 10, plus the newest copy of each of
/// the 7 most recent days that have a copy.
pub fn copies_to_drop(copies: &[(u32, String)]) -> Vec<u32> {
    let mut days: Vec<&str> = Vec::new();
    let mut drop = Vec::new();
    for (index, (revision, saved_at)) in copies.iter().enumerate() {
        let day = saved_at.get(..10).unwrap_or(saved_at);
        let first_of_day = !days.contains(&day);
        if first_of_day {
            days.push(day);
        }
        let kept = index < KEEP_NEWEST || (first_of_day && days.len() <= KEEP_DAYS);
        if !kept {
            drop.push(*revision);
        }
    }
    drop
}

/// Save ids are made by the game: letters, digits, "_" and "-", 8 to 64 long.
pub fn valid_slot_id(id: &str) -> bool {
    (8..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn copy(revision: u32, day: u32) -> (u32, String) {
        (revision, format!("2026-12-{day:02}T10:00:00.000Z"))
    }

    #[test]
    fn the_ten_newest_are_always_kept() {
        let copies: Vec<_> = (1..=10).rev().map(|r| copy(r, 5)).collect();
        assert!(copies_to_drop(&copies).is_empty());
    }

    #[test]
    fn older_copies_of_one_day_go() {
        let copies: Vec<_> = (1..=12).rev().map(|r| copy(r, 5)).collect();
        assert_eq!(copies_to_drop(&copies), vec![2, 1]);
    }

    #[test]
    fn one_copy_a_day_survives_for_seven_days() {
        // Ten saves today, then two on each of the nine days before.
        let mut copies: Vec<_> = (0..10).map(|i| copy(100 - i, 20)).collect();
        for back in 1..=9 {
            copies.push(copy(80 - back * 2, 20 - back));
            copies.push(copy(79 - back * 2, 20 - back));
        }
        let drop = copies_to_drop(&copies);
        let kept: Vec<u32> = copies
            .iter()
            .map(|c| c.0)
            .filter(|r| !drop.contains(r))
            .collect();
        assert_eq!(kept.len(), 16);
        assert_eq!(kept[10..], [78, 76, 74, 72, 70, 68]);
    }

    #[test]
    fn slot_ids() {
        assert!(valid_slot_id("abcd1234"));
        assert!(valid_slot_id("0b7c1c1e-6f0e-4a52-9b7a-000000000000"));
        for bad in [
            "",
            "short",
            "has space1",
            "../../etc/passwd",
            "a%2Fb_long_id",
            &"x".repeat(65),
        ] {
            assert!(!valid_slot_id(bad), "{bad}");
        }
    }
}

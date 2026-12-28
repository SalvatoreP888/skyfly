//! Persisted player preferences — 1:1 storage port of the TS original.
//!
//! TS source of truth (`C:\Users\sal\Documents\skyfly`):
//! - `src/main.ts` lines 20-47: `Prefs` type, defaults, storage key, load/save.
//! - `src/prefs.ts`: `bestTimes` sanitiser (finite `> 0` kept, else `0`).
//! - `src/main.ts` lines 111-113, 188-193, 349-381: quality tiers, settings rows.
//! - `index.html` has no settings fields; the dialog is built in `main.ts`.
//!
//! Storage key: `sunward.aster.v1` (verified in `main.ts`, not just the summary).
//! JSON shape (`JSON.stringify(prefs)`, key order preserved):
//! `{"quality":0,"invert":false,"metric":false,"sound":true,"gold":true,"fps":false,"best":[0,0,0,0]}`
//!
//! There is no camera/FOV preference in TS: cockpit/camera is transient
//! `main.ts` state, never persisted, so none is ported here.

/// localStorage key used by TS `main.ts` (`const store = 'sunward.aster.v1'`).
pub const STORAGE_KEY: &str = "sunward.aster.v1";

/// Quality tiers, TS `qualityNames` in `main.ts`: 0 Auto, 1 Economy, 2 High.
pub const QUALITY_NAMES: [&str; 3] = ["Auto", "Economy", "High"];

/// Player preferences. Field semantics mirror TS `Prefs` in `main.ts`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Prefs {
    /// Graphics quality tier: 0 Auto, 1 Economy, 2 High (cyclic in TS UI).
    pub quality: u8,
    /// Digital units: `true` = Metric (km/h, m), `false` = Knots/feet.
    pub metric: bool,
    /// Pitch input inverted (`Up to climb` when false).
    pub invert: bool,
    /// Mirror of `!sound`, kept in sync by `Default`/`from_json` for callers
    /// written against the `muted` sketch. TS has no `muted` field and never
    /// persists one: mutate `sound`, which is the field written to JSON.
    pub muted: bool,
    /// Engine sound enabled (TS `sound`, default `true`).
    pub sound: bool,
    /// Light: `true` = Golden hour, `false` = Daylight (TS `gold`).
    pub gold: bool,
    /// Show frame-rate readout (TS `fps`).
    pub fps: bool,
    /// Best Channel Run time in seconds per craft (`bestTimes(prefs.best, CRAFT.length)`),
    /// indexed by craft 0..4 (Swift S4, Petrel P7, Kestrel J2, Halcyon H1).
    /// `0.0` means "no time recorded" — TS `bestTimes` fills missing, invalid
    /// or non-positive entries with `0`, never `INFINITY`.
    pub best: [f64; 4],
}

impl Default for Prefs {
    fn default() -> Self {
        // TS defaults, main.ts lines 29-37 (`bestTimes(undefined, CRAFT.length)`).
        Prefs {
            quality: 0,
            metric: false,
            invert: false,
            muted: false,
            sound: true,
            gold: true,
            fps: false,
            best: [0.0; 4],
        }
    }
}

impl Prefs {
    /// Load from localStorage on wasm; `Default` on native, when the entry is
    /// missing/unreadable, or when the stored JSON is corrupt (TS `catch {}`).
    pub fn load() -> Prefs {
        #[cfg(target_arch = "wasm32")]
        {
            match storage_get(STORAGE_KEY) {
                Some(s) => Prefs::from_json(&s),
                None => Prefs::default(),
            }
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            Prefs::default()
        }
    }

    /// Persist to localStorage on wasm; no-op on native. Errors are swallowed,
    /// mirroring the TS `try { setItem } catch {}`.
    pub fn save(&self) {
        #[cfg(target_arch = "wasm32")]
        {
            let _ = storage_set(STORAGE_KEY, &self.to_json());
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            let _ = self;
        }
    }

    /// Serialise exactly as TS `JSON.stringify(prefs)`: compact, keys in
    /// `main.ts` declaration order, no `muted` key. `best` entries are passed
    /// through the `bestTimes` rule (finite `> 0` kept, else `0`) so the output
    /// is always valid JSON numbers (JS would write `null` for Infinity/NaN).
    pub fn to_json(&self) -> String {
        let b = |v: f64| fmt_num(clean_best(v));
        format!(
            "{{\"quality\":{},\"invert\":{},\"metric\":{},\"sound\":{},\"gold\":{},\"fps\":{},\"best\":[{},{},{},{}]}}",
            self.quality,
            self.invert,
            self.metric,
            self.sound,
            self.gold,
            self.fps,
            b(self.best[0]),
            b(self.best[1]),
            b(self.best[2]),
            b(self.best[3]),
        )
    }

    /// Parse the TS JSON shape. Pure and tolerant:
    /// - missing fields keep TS defaults; unknown fields are skipped (any nesting);
    /// - duplicate keys: last wins (as `Object.assign` + `JSON.parse`);
    /// - empty/corrupt/non-object input yields `Default` (TS load `catch {}`);
    /// - `quality` must be an integral tier 0..=2, else the Auto default `0`
    ///   (TS preserves invalid raw values; the Rust `u8` tier is sanitised);
    /// - bool fields must be JSON booleans, else that field's TS default;
    /// - `best` follows `bestTimes` for 4 craft: first 4 entries, padded with
    ///   `0`, each entry finite `> 0` kept else `0`, numeric strings coerced
    ///   (`Number('12') === 12` in the TS test), non-array yields `[0; 4]`;
    /// - a `muted` key is accepted for interop, but `sound` wins over it
    ///   regardless of key order; `muted` is re-synced to `!sound` at the end.
    pub fn from_json(s: &str) -> Prefs {
        let mut p = Prefs::default();
        let mut cur = Parser {
            b: s.as_bytes(),
            i: 0,
        };
        match parse_object(&mut cur, &mut p) {
            Ok(()) => {
                cur.skip_ws();
                if cur.i != cur.b.len() {
                    return Prefs::default();
                }
                p.muted = !p.sound;
                p
            }
            Err(()) => Prefs::default(),
        }
    }

    /// Record a finished course time for `craft` (0..4). Mirrors `main.ts`:
    /// improved when there is no old time (`0`) or `secs` is strictly faster.
    /// Non-finite or non-positive times, and out-of-range craft, never improve.
    /// Returns `true` if `best[craft]` was updated. Does not persist; the
    /// caller invokes `save()` (TS calls `save()` only on improvement).
    pub fn record_best(&mut self, craft: usize, secs: f64) -> bool {
        if craft >= self.best.len() || !secs.is_finite() || secs <= 0.0 {
            return false;
        }
        let old = clean_best(self.best[craft]);
        if old == 0.0 || secs < old {
            self.best[craft] = secs;
            true
        } else {
            false
        }
    }
}

/// `bestTimes` rule for one entry: finite and `> 0` kept, else `0` (none).
fn clean_best(v: f64) -> f64 {
    if v.is_finite() && v > 0.0 {
        v
    } else {
        0.0
    }
}

/// Format a finite f64 like JS `JSON.stringify`: `0` for `0.0`, no trailing
/// `.0` for integral values (Rust `Display` already does both).
fn fmt_num(v: f64) -> String {
    format!("{v}")
}

// ---------- minimal JSON parser for this flat schema (no serde in Cargo.toml) ----------

struct Parser<'a> {
    b: &'a [u8],
    i: usize,
}

impl<'a> Parser<'a> {
    fn peek(&self) -> Option<u8> {
        self.b.get(self.i).copied()
    }

    fn skip_ws(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.i += 1;
        }
    }

    fn eat(&mut self, c: u8) -> Result<(), ()> {
        self.skip_ws();
        if self.peek() == Some(c) {
            self.i += 1;
            Ok(())
        } else {
            Err(())
        }
    }

    fn literal(&mut self, lit: &[u8]) -> Result<(), ()> {
        if self.b.len() - self.i >= lit.len() && &self.b[self.i..self.i + lit.len()] == lit {
            self.i += lit.len();
            Ok(())
        } else {
            Err(())
        }
    }

    fn string(&mut self) -> Result<String, ()> {
        self.skip_ws();
        if self.peek() != Some(b'"') {
            return Err(());
        }
        self.i += 1;
        let mut out = String::new();
        loop {
            let c = self.peek().ok_or(())?;
            self.i += 1;
            match c {
                b'"' => return Ok(out),
                b'\\' => {
                    let e = self.peek().ok_or(())?;
                    self.i += 1;
                    match e {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let hi = self.hex4()?;
                            if (0xD800..0xDC00).contains(&hi)
                                && self.peek() == Some(b'\\')
                                && self.b.get(self.i + 1) == Some(&b'u')
                            {
                                self.i += 2;
                                let lo = self.hex4()?;
                                let cp = 0x10000
                                    + (((hi - 0xD800) as u32) << 10)
                                    + (lo as u32).wrapping_sub(0xDC00);
                                out.push(char::from_u32(cp).unwrap_or('\u{FFFD}'));
                            } else {
                                out.push(char::from_u32(hi as u32).unwrap_or('\u{FFFD}'));
                            }
                        }
                        _ => return Err(()),
                    }
                }
                0x00..=0x1F => return Err(()),
                _ => {
                    // Copy the full UTF-8 scalar starting at c.
                    let start = self.i - 1;
                    let len = utf8_len(c);
                    let end = start + len;
                    if end > self.b.len() {
                        return Err(());
                    }
                    match std::str::from_utf8(&self.b[start..end]) {
                        Ok(s) => out.push_str(s),
                        Err(_) => return Err(()),
                    }
                    self.i = end;
                }
            }
        }
    }

    fn hex4(&mut self) -> Result<u16, ()> {
        let mut v: u16 = 0;
        for _ in 0..4 {
            let c = self.peek().ok_or(())?;
            self.i += 1;
            let d = match c {
                b'0'..=b'9' => c - b'0',
                b'a'..=b'f' => c - b'a' + 10,
                b'A'..=b'F' => c - b'A' + 10,
                _ => return Err(()),
            };
            v = (v << 4) | d as u16;
        }
        Ok(v)
    }

    fn number(&mut self) -> Result<f64, ()> {
        self.skip_ws();
        let start = self.i;
        if self.peek() == Some(b'-') {
            self.i += 1;
        }
        match self.peek().ok_or(())? {
            b'0' => self.i += 1,
            b'1'..=b'9' => {
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.i += 1;
                }
            }
            _ => return Err(()),
        }
        if self.peek() == Some(b'.') {
            self.i += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(());
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.i += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.i += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.i += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(());
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.i += 1;
            }
        }
        std::str::from_utf8(&self.b[start..self.i])
            .map_err(|_| ())?
            .parse::<f64>()
            .map_err(|_| ())
    }

    /// Skip any JSON value (for unknown fields and wrong-typed known fields).
    fn skip_value(&mut self) -> Result<(), ()> {
        self.skip_ws();
        match self.peek().ok_or(())? {
            b'"' => {
                self.string()?;
                Ok(())
            }
            b'{' => {
                self.i += 1;
                self.skip_ws();
                if self.peek() == Some(b'}') {
                    self.i += 1;
                    return Ok(());
                }
                loop {
                    self.string()?;
                    self.eat(b':')?;
                    self.skip_value()?;
                    self.skip_ws();
                    match self.peek() {
                        Some(b',') => self.i += 1,
                        Some(b'}') => {
                            self.i += 1;
                            return Ok(());
                        }
                        _ => return Err(()),
                    }
                }
            }
            b'[' => {
                self.i += 1;
                self.skip_ws();
                if self.peek() == Some(b']') {
                    self.i += 1;
                    return Ok(());
                }
                loop {
                    self.skip_value()?;
                    self.skip_ws();
                    match self.peek() {
                        Some(b',') => self.i += 1,
                        Some(b']') => {
                            self.i += 1;
                            return Ok(());
                        }
                        _ => return Err(()),
                    }
                }
            }
            b't' => self.literal(b"true"),
            b'f' => self.literal(b"false"),
            b'n' => self.literal(b"null"),
            b'-' | b'0'..=b'9' => self.number().map(|_| ()),
            _ => Err(()),
        }
    }

    /// A JSON boolean if the next token is one; otherwise skip the value and
    /// return `None` (caller keeps/sets the TS default for that field).
    fn bool_value(&mut self) -> Result<Option<bool>, ()> {
        self.skip_ws();
        match self.peek() {
            Some(b't') => {
                self.literal(b"true")?;
                Ok(Some(true))
            }
            Some(b'f') => {
                self.literal(b"false")?;
                Ok(Some(false))
            }
            _ => {
                self.skip_value()?;
                Ok(None)
            }
        }
    }
}

fn utf8_len(lead: u8) -> usize {
    if lead < 0x80 {
        1
    } else if lead >= 0xF0 {
        4
    } else if lead >= 0xE0 {
        3
    } else {
        2
    }
}

/// Parse `{ ... }` into `p`. Any syntax error is `Err` (whole input defaults).
fn parse_object(cur: &mut Parser, p: &mut Prefs) -> Result<(), ()> {
    cur.eat(b'{')?;
    cur.skip_ws();
    if cur.peek() == Some(b'}') {
        cur.i += 1;
        return Ok(());
    }
    let mut seen_sound = false;
    loop {
        let key = cur.string()?;
        cur.eat(b':')?;
        match key.as_str() {
            "quality" => {
                cur.skip_ws();
                if matches!(cur.peek(), Some(b'-' | b'0'..=b'9')) {
                    let v = cur.number()?;
                    p.quality = if v.is_finite() && v.fract() == 0.0 && (0.0..=2.0).contains(&v) {
                        v as u8
                    } else {
                        0
                    };
                } else {
                    cur.skip_value()?;
                    p.quality = 0;
                }
            }
            "invert" => p.invert = cur.bool_value()?.unwrap_or(false),
            "metric" => p.metric = cur.bool_value()?.unwrap_or(false),
            "sound" => {
                seen_sound = true;
                let v = cur.bool_value()?.unwrap_or(true);
                p.sound = v;
                p.muted = !v;
            }
            "muted" => {
                // Interop only: consumed but ignored once `sound` was seen, so
                // `sound` wins regardless of key order.
                let v = cur.bool_value()?.unwrap_or(false);
                if !seen_sound {
                    p.muted = v;
                    p.sound = !v;
                }
            }
            "gold" => p.gold = cur.bool_value()?.unwrap_or(true),
            "fps" => p.fps = cur.bool_value()?.unwrap_or(false),
            "best" => p.best = parse_best(cur)?,
            _ => cur.skip_value()?,
        }
        cur.skip_ws();
        match cur.peek() {
            Some(b',') => cur.i += 1,
            Some(b'}') => {
                cur.i += 1;
                return Ok(());
            }
            _ => return Err(()),
        }
    }
}

/// `bestTimes(stored, 4)`: non-array -> zeros; else first 4 entries, padded.
fn parse_best(cur: &mut Parser) -> Result<[f64; 4], ()> {
    cur.skip_ws();
    if cur.peek() != Some(b'[') {
        cur.skip_value()?;
        return Ok([0.0; 4]);
    }
    cur.i += 1;
    let mut out = [0.0f64; 4];
    cur.skip_ws();
    if cur.peek() == Some(b']') {
        cur.i += 1;
        return Ok(out);
    }
    let mut idx = 0usize;
    loop {
        let v = best_entry(cur)?;
        if idx < 4 {
            out[idx] = v;
        }
        idx += 1;
        cur.skip_ws();
        match cur.peek() {
            Some(b',') => cur.i += 1,
            Some(b']') => {
                cur.i += 1;
                return Ok(out);
            }
            _ => return Err(()),
        }
    }
}

/// One `best` entry under JS `Number(...)` coercion, then the `> 0` rule.
fn best_entry(cur: &mut Parser) -> Result<f64, ()> {
    cur.skip_ws();
    let v = match cur.peek().ok_or(())? {
        b'"' => {
            let s = cur.string()?;
            s.trim().parse::<f64>().unwrap_or(f64::NAN)
        }
        b't' => {
            cur.literal(b"true")?;
            1.0
        }
        b'f' => {
            cur.literal(b"false")?;
            0.0
        }
        b'n' => {
            cur.literal(b"null")?;
            0.0
        }
        b'-' | b'0'..=b'9' => cur.number()?,
        b'{' | b'[' => {
            cur.skip_value()?;
            f64::NAN
        }
        _ => return Err(()),
    };
    Ok(clean_best(v))
}

// ---------- wasm localStorage via js-sys Reflect (web-sys "Storage" feature is off) ----------

#[cfg(target_arch = "wasm32")]
fn storage_get(key: &str) -> Option<String> {
    use wasm_bindgen::{JsCast, JsValue};
    let window = web_sys::window()?;
    let storage = js_sys::Reflect::get(window.as_ref(), &JsValue::from_str("localStorage")).ok()?;
    let get_item = js_sys::Reflect::get(&storage, &JsValue::from_str("getItem")).ok()?;
    let f = get_item.dyn_ref::<js_sys::Function>()?;
    let v = f.call1(&storage, &JsValue::from_str(key)).ok()?;
    v.as_string()
}

#[cfg(target_arch = "wasm32")]
fn storage_set(key: &str, value: &str) -> Result<(), ()> {
    use wasm_bindgen::{JsCast, JsValue};
    let window = web_sys::window().ok_or(())?;
    let storage = js_sys::Reflect::get(window.as_ref(), &JsValue::from_str("localStorage"))
        .map_err(|_| ())?;
    let set_item = js_sys::Reflect::get(&storage, &JsValue::from_str("setItem")).map_err(|_| ())?;
    let f = set_item.dyn_ref::<js_sys::Function>().ok_or(())?;
    f.call2(&storage, &JsValue::from_str(key), &JsValue::from_str(value))
        .map_err(|_| ())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // Exactly what TS JSON.stringify(prefs) writes (main.ts declaration order).
    const TS_JSON: &str = r#"{"quality":2,"invert":true,"metric":true,"sound":false,"gold":false,"fps":true,"best":[61.2,64.9,0,73.5]}"#;

    #[test]
    fn parses_ts_shaped_literal() {
        let p = Prefs::from_json(TS_JSON);
        assert_eq!(p.quality, 2);
        assert!(p.invert);
        assert!(p.metric);
        assert!(!p.sound);
        assert!(p.muted); // mirror of !sound
        assert!(!p.gold);
        assert!(p.fps);
        assert_eq!(p.best, [61.2, 64.9, 0.0, 73.5]);
        assert_eq!(QUALITY_NAMES[p.quality as usize], "High");
    }

    #[test]
    fn serializes_to_ts_shape_and_round_trips() {
        let p = Prefs {
            quality: 2,
            metric: true,
            invert: true,
            muted: true,
            sound: false,
            gold: false,
            fps: true,
            best: [61.2, 64.9, 0.0, 73.5],
        };
        let s = p.to_json();
        assert_eq!(s, TS_JSON);
        for key in [
            "\"quality\"",
            "\"invert\"",
            "\"metric\"",
            "\"sound\"",
            "\"gold\"",
            "\"fps\"",
            "\"best\"",
        ] {
            assert!(s.contains(key), "missing key {key} in {s}");
        }
        assert!(!s.contains("muted"), "TS shape has no muted key: {s}");
        assert_eq!(Prefs::from_json(&s), p);
    }

    #[test]
    fn defaults_match_ts() {
        let d = Prefs::default();
        assert_eq!(d.quality, 0);
        assert!(!d.metric && !d.invert && !d.muted && !d.fps);
        assert!(d.sound && d.gold);
        assert_eq!(d.best, [0.0; 4]);
        assert_eq!(
            d.to_json(),
            r#"{"quality":0,"invert":false,"metric":false,"sound":true,"gold":true,"fps":false,"best":[0,0,0,0]}"#
        );
        assert_eq!(Prefs::from_json("{}"), d);
        assert_eq!(Prefs::from_json(&d.to_json()), d);
    }

    #[test]
    fn empty_and_corrupt_yield_defaults() {
        for s in [
            "",
            "   ",
            "not json",
            "{",
            r#"{"quality":}"#,
            r#"{"quality":1"#,
            "{} trailing",
            "[]",
            "null",
            "123",
            r#""oops""#,
        ] {
            assert_eq!(Prefs::from_json(s), Prefs::default(), "input: {s:?}");
        }
    }

    #[test]
    fn missing_and_extra_fields_are_tolerated() {
        let p = Prefs::from_json(
            r#"{"quality":1,"best":[10],"unknown":{"a":[1,"x",{"b":true}]},"note":"hi\"}"}"#,
        );
        assert_eq!(p.quality, 1);
        assert_eq!(p.best, [10.0, 0.0, 0.0, 0.0]);
        assert!(p.sound && p.gold);
        // Pretty-printed / reordered TS-equivalent JSON.
        let p2 = Prefs::from_json("{\n \"fps\": true,\n \"quality\": 2.0\n}");
        assert!(p2.fps);
        assert_eq!(p2.quality, 2);
        // Duplicate keys: last wins.
        assert_eq!(Prefs::from_json(r#"{"quality":1,"quality":2}"#).quality, 2);
    }

    #[test]
    fn quality_tiers_validated() {
        for (json, want) in [
            (r#"{"quality":0}"#, 0),
            (r#"{"quality":1}"#, 1),
            (r#"{"quality":2}"#, 2),
            (r#"{"quality":2.0}"#, 2),
            (r#"{"quality":3}"#, 0),
            (r#"{"quality":-1}"#, 0),
            (r#"{"quality":1.5}"#, 0),
            (r#"{"quality":"2"}"#, 0),
            (r#"{"quality":true}"#, 0),
        ] {
            assert_eq!(Prefs::from_json(json).quality, want, "input: {json}");
        }
    }

    #[test]
    fn bool_fields_fall_back_to_ts_defaults_on_wrong_type() {
        let p = Prefs::from_json(r#"{"invert":1,"metric":"yes","sound":0,"gold":null,"fps":"x"}"#);
        assert_eq!(p, Prefs::default());
    }

    #[test]
    fn muted_key_interop_sound_wins() {
        let p = Prefs::from_json(r#"{"muted":true}"#);
        assert!(!p.sound && p.muted);
        let p = Prefs::from_json(r#"{"sound":true,"muted":true}"#);
        assert!(p.sound && !p.muted);
        let p = Prefs::from_json(r#"{"muted":true,"sound":true}"#);
        assert!(p.sound && !p.muted);
    }

    #[test]
    fn best_array_length_and_coercion() {
        // Shorter arrays padded (3-slot saves migrating to 4 craft).
        assert_eq!(
            Prefs::from_json(r#"{"best":[61.2,64.9]}"#).best,
            [61.2, 64.9, 0.0, 0.0]
        );
        // Longer arrays truncated to 4.
        assert_eq!(
            Prefs::from_json(r#"{"best":[1,2,3,4,5]}"#).best,
            [1.0, 2.0, 3.0, 4.0]
        );
        // TS bestTimes test case: [-4, NaN, '12'] -> [0, 0, 12] (NaN impossible in JSON).
        assert_eq!(
            Prefs::from_json(r#"{"best":[-4,0,"12",5]}"#).best,
            [0.0, 0.0, 12.0, 5.0]
        );
        assert_eq!(Prefs::from_json(r#"{"best":[]}"#).best, [0.0; 4]);
        assert_eq!(Prefs::from_json(r#"{"best":"oops"}"#).best, [0.0; 4]);
        assert_eq!(Prefs::from_json(r#"{"best":null}"#).best, [0.0; 4]);
        assert_eq!(
            Prefs::from_json(r#"{"best":[1e999,7]}"#).best,
            [0.0, 7.0, 0.0, 0.0]
        );
    }

    #[test]
    fn to_json_sanitizes_best_like_best_times() {
        let mut p = Prefs::default();
        p.best = [f64::INFINITY, f64::NAN, -3.0, 12.5];
        assert_eq!(
            p.to_json(),
            r#"{"quality":0,"invert":false,"metric":false,"sound":true,"gold":true,"fps":false,"best":[0,0,0,12.5]}"#
        );
        assert_eq!(Prefs::from_json(&p.to_json()).best, [0.0, 0.0, 0.0, 12.5]);
    }

    #[test]
    fn record_best_is_monotonic() {
        let mut p = Prefs::default();
        assert!(p.record_best(1, 65.0)); // first time (old == 0)
        assert_eq!(p.best[1], 65.0);
        assert!(!p.record_best(1, 70.0)); // slower: no improvement
        assert!(!p.record_best(1, 65.0)); // equal: no improvement
        assert_eq!(p.best[1], 65.0);
        assert!(p.record_best(1, 64.9)); // faster
        assert_eq!(p.best[1], 64.9);
        // Invalid times never recorded.
        for bad in [0.0, -1.0, f64::INFINITY, f64::NAN] {
            assert!(!p.record_best(2, bad), "bad={bad}");
        }
        assert_eq!(p.best[2], 0.0);
        // Out-of-range craft: false, no panic, other slots untouched.
        assert!(!p.record_best(4, 1.0));
        assert!(!p.record_best(usize::MAX, 1.0));
        assert_eq!(p.best, [0.0, 64.9, 0.0, 0.0]);
    }

    #[test]
    fn storage_key_is_ts_key() {
        assert_eq!(STORAGE_KEY, "sunward.aster.v1");
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn native_load_is_default_and_save_is_noop() {
        assert_eq!(Prefs::load(), Prefs::default());
        Prefs::default().save(); // must not panic
    }
}

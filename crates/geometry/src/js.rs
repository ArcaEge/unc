//! JavaScript's rules for arithmetic, and vectors worked by them.
//!
//! This code was ported from JavaScript and is checked against it to the
//! last bit, so numbers follow the same rules: NaN, Math.min and Math.max,
//! and V8's Math.hypot. Sines and cosines come from the page's own Math.

/// Math.max(a, b).
#[inline]
pub fn jmax(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else if b > a {
        b
    } else if a == 0.0 && a.is_sign_negative() {
        b
    } else {
        a
    }
}

/// Math.min(a, b).
#[inline]
pub fn jmin(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else if b < a {
        b
    } else if a == 0.0 && b.is_sign_negative() {
        b
    } else {
        a
    }
}

/// Whether a number counts as true in JavaScript.
#[inline]
pub fn truthy(x: f64) -> bool {
    x != 0.0 && !x.is_nan()
}

/// `x || fallback`.
#[inline]
pub fn or(x: f64, fallback: f64) -> f64 {
    if truthy(x) {
        x
    } else {
        fallback
    }
}

/// V8's Math.hypot for three numbers.
pub fn hypot3(a: f64, b: f64, c: f64) -> f64 {
    hypot(&[a, b, c])
}

/// V8's Math.hypot: scaled by the largest, summed with Kahan's
/// compensation.
pub fn hypot(numbers: &[f64]) -> f64 {
    let mut values = [0.0f64; 4];
    for (k, x) in numbers.iter().enumerate() {
        values[k] = x.abs();
    }
    let values = &values[..numbers.len()];
    let mut max = 0.0f64;
    let mut nan = false;
    for &v in values {
        if v.is_nan() {
            nan = true;
        } else if v > max {
            max = v;
        }
    }
    if max == f64::INFINITY {
        return f64::INFINITY;
    }
    if nan {
        return f64::NAN;
    }
    if max == 0.0 {
        return 0.0;
    }
    let mut sum = 0.0f64;
    let mut compensation = 0.0f64;
    for &v in values {
        let n = v / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}

pub type V3 = [f64; 3];

#[inline]
pub fn sub3(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
#[inline]
pub fn add3(a: V3, b: V3) -> V3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
#[inline]
pub fn scale3(a: V3, s: f64) -> V3 {
    [a[0] * s, a[1] * s, a[2] * s]
}
#[inline]
pub fn dot3(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
#[inline]
pub fn cross3(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
/// parasolid_brep.js's length3: a plain square root.
#[inline]
pub fn length3(a: V3) -> f64 {
    (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt()
}
/// parasolid_brep.js's unit3.
#[inline]
pub fn unit3(a: V3) -> V3 {
    let l = or(length3(a), 1.0);
    [a[0] / l, a[1] / l, a[2] / l]
}
/// fusion_brep.js's unit3, which measures with Math.hypot.
#[inline]
pub fn unit3_hypot(a: V3) -> V3 {
    let l = or(hypot3(a[0], a[1], a[2]), 1.0);
    [a[0] / l, a[1] / l, a[2] / l]
}

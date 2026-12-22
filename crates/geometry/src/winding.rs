//! How far curves wind, and how finely that needs them drawn.

use crate::js::{cross3, dot3, length3, scale3, sub3, V3};
use std::f64::consts::PI;

/// The finest turn between two samples of a curve: 7.5 degrees.
pub const TURN: f64 = PI / 24.0;

/// The angle a run of points turns through in all. For a spline's control
/// points that is never less than the curve itself turns, however few
/// samples of it would show it: sixteen of them, one a turn, make a helix
/// look straight.
pub fn turning(points: impl Iterator<Item = V3> + Clone) -> f64 {
    let mut length = 0.0;
    let mut last: Option<V3> = None;
    for p in points.clone() {
        if let Some(q) = last {
            length += length3(sub3(p, q));
        }
        last = Some(p);
    }
    let mut turned = 0.0;
    let mut last: Option<V3> = None;
    let mut before: Option<V3> = None;
    for p in points {
        let Some(q) = last else {
            last = Some(p);
            continue;
        };
        let step = sub3(p, q);
        let size = length3(step);
        // Points all but on top of one another have no direction.
        if !(size > length * 1e-5) {
            continue;
        }
        let way = scale3(step, 1.0 / size);
        if let Some(b) = before {
            turned += length3(cross3(b, way)).atan2(dot3(b, way));
        }
        before = Some(way);
        last = Some(p);
    }
    turned
}

/// How many pieces a curve that turns this far takes, at least `least`.
pub fn pieces_for(turned: f64, least: f64) -> f64 {
    let pieces = (turned / TURN).ceil();
    if pieces > least {
        pieces.min(4096.0)
    } else {
        least
    }
}

/// Where on a surface a point is, tried from each place in `starts` that
/// looks likely, for a surface that winds past itself (a thread, a coil):
/// the nearest start can be on the next turn, and steps from there never
/// reach the right one. `across` is how many starts make one row; `settle`
/// steps from a start to the nearest point and says how far off it ends.
pub fn settle_among(starts: usize, across: usize, measure: impl Fn(usize) -> f64, mut settle: impl FnMut(usize) -> (f64, f64, f64), nearest: usize) -> (f64, f64) {
    // Within 0.01 mm it is on the surface.
    const ON: f64 = 1e-3;
    let first = settle(nearest);
    if first.2 <= ON {
        return (first.0, first.1);
    }
    let mut order: Vec<(f64, usize)> = (0..starts).map(|k| (measure(k), k)).filter(|x| !x.0.is_nan()).collect();
    let keep = order.len().min(256);
    if keep == 0 {
        return (first.0, first.1);
    }
    if keep < order.len() {
        order.select_nth_unstable_by(keep - 1, |a, b| a.0.total_cmp(&b.0));
        order.truncate(keep);
    }
    order.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut tried = vec![nearest];
    let mut best = first;
    for (_, k) in order {
        let beside = |&t: &usize| (k / across).abs_diff(t / across) <= 2 && (k % across).abs_diff(t % across) <= 2;
        if tried.iter().any(beside) {
            continue;
        }
        tried.push(k);
        let next = settle(k);
        if next.2 < best.2 {
            best = next;
        }
        if best.2 <= ON || tried.len() > 12 {
            break;
        }
    }
    (best.0, best.1)
}

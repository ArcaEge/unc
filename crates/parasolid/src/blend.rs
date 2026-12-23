//! A ball rolled along a spine, which is what a fillet's surface is: a frame
//! carried along the spine, and which part of the way round it a face covers.

use crate::shape::slopes;
use crate::*;

/// Lengths are in metres.
pub struct Rolled {
    pub spine: Vec<V3>,
    /// How far along each point is.
    pub at: Vec<f64>,
    /// Which way it goes at each, and a direction square to that which turns
    /// no more than it must.
    pub ways: Vec<V3>,
    pub frame: Vec<V3>,
    pub closed: bool,
}

/// What a face covers of the way round: from `low` on by `sweep`, and how
/// far its outside is away from the spine rather than towards it.
pub struct Cover {
    pub low: f64,
    pub sweep: f64,
    pub outward: f64,
}

impl Rolled {
    /// With a face's loops and the ball's radius, the spine goes on past its
    /// ends as far as the face does.
    pub fn new(mut spine: Vec<V3>, face: Option<(&[Vec<V3>], f64)>) -> Rolled {
        let closed = spine.len() > 3 && meets(spine[0], spine[spine.len() - 1]);
        if let (Some((loops, radius)), false) = (face, closed) {
            let reach = |end: V3, before: V3| {
                let way = unit3(sub3(end, before));
                let past = loops.iter().flatten().map(|&p| dot3(sub3(p, end), way)).filter(|&d| d < radius * 4.0).fold(0.0, f64::max);
                (past > 1e-9).then(|| add3(end, scale3(way, past + radius * 0.01)))
            };
            let last = spine.len() - 1;
            let (first, on) = (reach(spine[0], spine[1]), reach(spine[last], spine[last - 1]));
            spine.extend(on);
            if let Some(p) = first {
                spine.insert(0, p);
            }
        }
        let (at, _) = lengths_of(&spine);
        let last = spine.len() - 1;
        let ways: Vec<V3> = slopes(&at, &spine.iter().map(|p| p.to_vec()).collect::<Vec<_>>(), closed).iter().map(|d| unit3(v3_of(d))).collect();
        let mut frame: Vec<V3> = Vec::new();
        let mut x = across(ways[0]);
        for &t in &ways {
            x = unit3(sub3(x, scale3(t, dot3(x, t))));
            frame.push(x);
        }
        // What it is out by when it comes round is shared along the way.
        if closed {
            let (from, to) = (frame[last], frame[0]);
            let twist = unsafe { atan2(dot3(cross3(from, to), ways[0]), dot3(from, to)) };
            for k in 0..=last {
                let turn = twist * at[k] / at[last];
                frame[k] = unsafe { add3(scale3(frame[k], cos(turn)), scale3(cross3(ways[k], frame[k]), sin(turn))) };
            }
        }
        Rolled { spine, at, ways, frame, closed }
    }

    /// A point as an angle about the spine, with the spine's way and place
    /// beside it.
    pub fn about(&self, p: V3) -> (f64, V3, V3) {
        let spine = &self.spine;
        let (mut best, mut miss) = ((0, 0.0), f64::INFINITY);
        for k in 0..spine.len() - 1 {
            let step = sub3(spine[k + 1], spine[k]);
            let part = jmin(1.0, jmax(0.0, dot3(sub3(p, spine[k]), step) / dot3(step, step)));
            let d = distance3(add3(spine[k], scale3(step, part)), p);
            if d < miss {
                (best, miss) = ((k, part), d);
            }
        }
        let (k, part) = best;
        let mix = |a: V3, b: V3| add3(scale3(a, 1.0 - part), scale3(b, part));
        let t = unit3(mix(self.ways[k], self.ways[k + 1]));
        let x = unit3(mix(self.frame[k], self.frame[k + 1]));
        let c = mix(spine[k], spine[k + 1]);
        let q = sub3(p, c);
        (unsafe { atan2(dot3(q, cross3(t, x)), dot3(q, x)) }, t, c)
    }

    /// `loops` go round the face with its outside up.
    pub fn cover(&self, loops: &[Vec<V3>]) -> Option<Cover> {
        let seen: Vec<Vec<(f64, V3, V3)>> = loops.iter().map(|ring| ring.iter().map(|&p| self.about(p)).collect()).collect();
        let mut angles: Vec<f64> = seen.iter().flatten().map(|a| a.0).collect();
        angles.sort_by(f64::total_cmp);
        // It covers all but the widest gap between them.
        let (mut low, mut gap) = (*angles.first()?, angles[0] + TWO_PI - angles[angles.len() - 1]);
        for pair in angles.windows(2) {
            if pair[1] - pair[0] > gap {
                (low, gap) = (pair[1], pair[1] - pair[0]);
            }
        }
        let sweep = TWO_PI - gap;
        // The loops keep the face on their left, which tells which way is up.
        let mut outward = 0.0;
        for (ring, seen) in loops.iter().zip(&seen) {
            for k in 0..ring.len() {
                let (angle, t, _) = seen[k];
                let into = sweep / 2.0 - ((angle - low) % TWO_PI + TWO_PI) % TWO_PI;
                outward -= dot3(sub3(ring[(k + 1) % ring.len()], ring[k]), t) * into;
            }
        }
        Some(Cover { low, sweep, outward })
    }
}

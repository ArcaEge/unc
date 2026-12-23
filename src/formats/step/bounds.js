// How big a STEP file's shapes are where they are placed, as OpenCascade
// measures them. How finely it meshes goes by the size of the whole design,
// which no piece of it can tell, so the size is worked out here and the pieces
// are told how fine to be.
//
// OpenCascade measures a box around each face. Around a flat one it is that
// of its edges, around a round one that of the whole patch from its least to
// its greatest angle, and around a spline that of the points that shape it,
// which may stand out from the face itself. It is done the same here.

import { textOf, valuesOf } from './graph.js';

const TURN = 2 * Math.PI;
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const plus = (a, b, by = 1) => [a[0] + b[0] * by, a[1] + b[1] * by, a[2] + b[2] * by];
const unit = (v) => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const inTurn = (t) => ((t % TURN) + TURN) % TURN;

// The three axes of a placement: `z` as given, `x` as near to what was given
// as is square to it.
function frame(at, axis, towards) {
    const z = unit(axis || [0, 0, 1]);
    let x = towards || [1, 0, 0];
    x = minus(x, z.map((c) => c * dot(x, z)));
    if (Math.hypot(...x) < 1e-9) x = Math.abs(z[0]) < 0.9 ? minus([1, 0, 0], z.map((c) => c * z[0])) : minus([0, 1, 0], z.map((c) => c * z[1]));
    x = unit(x);
    return { at, x, y: cross(z, x), z };
}
const place = ({ at, x, y, z }, a, b, c = 0) => [0, 1, 2].map((k) => at[k] + a * x[k] + b * y[k] + c * z[k]);

// A point of a B-spline at `t`, by de Boor's scheme. `poles` have a fourth
// number, their weight.
function splineAt({ degree, knots, poles }, t) {
    const n = poles.length;
    let span = degree;
    while (span < n - 1 && t >= knots[span + 1]) span++;
    const d = [];
    for (let j = 0; j <= degree; j++) { const [x, y, z, w] = poles[span - degree + j]; d.push([x * w, y * w, z * w, w]); }
    for (let r = 1; r <= degree; r++) {
        for (let j = degree; j >= r; j--) {
            const low = knots[span - degree + j];
            const high = knots[span + 1 + j - r];
            const by = high > low ? (t - low) / (high - low) : 0;
            for (let k = 0; k < 4; k++) d[j][k] = (1 - by) * d[j - 1][k] + by * d[j][k];
        }
    }
    const [x, y, z, w] = d[degree];
    return [x / w, y / w, z / w];
}

// The basis functions of a B-spline that aren't zero at `t`, and how each
// changes there: { first, at, change }, `first` being the first one's place.
function basisAt(degree, knots, count, t) {
    let span = degree;
    while (span < count - 1 && t >= knots[span + 1]) span++;
    let at = [1];
    let below = at;
    for (let d = 1; d <= degree; d++) {
        below = at;
        const next = Array(d + 1).fill(0);
        for (let k = 0; k < d; k++) {
            const [low, high] = [knots[span - d + 1 + k], knots[span + 1 + k]];
            const share = high > low ? below[k] / (high - low) : 0;
            next[k] += share * (high - t);
            next[k + 1] += share * (t - low);
        }
        at = next;
    }
    const change = Array(degree + 1).fill(0);
    for (let k = 0; k < degree; k++) {
        const [low, high] = [knots[span - degree + 1 + k], knots[span + 1 + k]];
        const share = high > low ? (degree * below[k]) / (high - low) : 0;
        change[k] -= share;
        change[k + 1] += share;
    }
    return { first: span - degree, at, change };
}
// A point on a B-spline surface, and how it moves along `u` and along `v`.
function surfaceAt({ u, v, poles }, s, t) {
    const [a, b] = [basisAt(u.degree, u.knots, poles.length, s), basisAt(v.degree, v.knots, poles[0].length, t)];
    const sums = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
    a.at.forEach((_, i) => b.at.forEach((__, j) => {
        const [x, y, z, w] = poles[a.first + i][b.first + j];
        [a.at[i] * b.at[j], a.change[i] * b.at[j], a.at[i] * b.change[j]].forEach((by, n) => {
            const sum = sums[n];
            sum[0] += by * w * x; sum[1] += by * w * y; sum[2] += by * w * z; sum[3] += by * w;
        });
    }));
    const [p, du, dv] = sums;
    const point = [p[0] / p[3], p[1] / p[3], p[2] / p[3]];
    const along = (d) => [0, 1, 2].map((k) => (d[k] - d[3] * point[k]) / p[3]);
    return { point, du: along(du), dv: along(dv) };
}
// Which of a direction's poles have a say between `low` and `high`, as
// OpenCascade counts them: [first, last].
function polesBetween({ degree, breaks, times }, count, low, high) {
    if (low <= breaks[0] && high >= breaks.at(-1)) return [0, count - 1];
    const under = (t) => { let k = 0; while (k + 1 < breaks.length && breaks[k + 1] <= t) k++; return k; };
    const before = (k) => times.slice(1, k + 1).reduce((sum, n) => sum + n, 0);
    const last = Math.min(under(high) + 1, breaks.length - 1);
    return [Math.max(0, before(under(low))), Math.min(count - 1, before(last) + degree - times[last])];
}

// Shapes that a box is put around, each { reach(w) } giving the least and
// greatest of x·w over it for a direction w.
const pointsReach = (points, grow = 0) => (w) => {
    let least = Infinity;
    let most = -Infinity;
    for (const p of points) { const d = p[0] * w[0] + p[1] * w[1] + p[2] * w[2]; if (d < least) least = d; if (d > most) most = d; }
    const by = grow * Math.hypot(...w);
    return [least - by, most + by];
};
// An ellipse's arc from angle `from` to `to`.
const arcReach = (axes, a, b, from, to) => {
    const [p, q] = [from, to].map((t) => place(axes, a * Math.cos(t), b * Math.sin(t)));
    return (w) => {
        const ends = [dot(p, w), dot(q, w)];
        let least = Math.min(...ends);
        let most = Math.max(...ends);
        const [u, v] = [a * dot(axes.x, w), b * dot(axes.y, w)];
        const far = Math.hypot(u, v);
        const top = Math.atan2(v, u);
        const centre = dot(axes.at, w);
        if (inTurn(top - from) <= to - from) most = Math.max(most, centre + far);
        if (inTurn(top + Math.PI - from) <= to - from) least = Math.min(least, centre - far);
        return [least, most];
    };
};

// A torus's ring, for which OpenCascade takes the corners of an octagon
// around it.
const octagonReach = (axes, r, from, to) => {
    const start = inTurn(from);
    const long = Math.min(TURN, to - from);
    const eighth = Math.PI / 4;
    const wide = r / Math.cos(Math.min(long, eighth) / 2);
    const at = (t, by) => place(axes, by * Math.cos(t), by * Math.sin(t));
    const points = [start, start + long].flatMap((t) => [at(t, r), at(t, wide)]);
    for (let n = Math.floor(start / eighth) + 1; n <= Math.floor((start + long) / eighth); n++) points.push(at(n * eighth, wide));
    return pointsReach(points);
};

// Joins intervals of angles into one: the turn without its widest gap.
function together(intervals) {
    const sorted = intervals.map(([a, b]) => (b - a >= TURN - 1e-6 ? [0, TURN] : [inTurn(a), inTurn(a) + b - a])).sort((one, two) => one[0] - two[0]);
    if (!sorted.length) return [0, TURN];
    let [start, end] = sorted[0];
    let gap = 0;
    let after = null;
    for (const [a, b] of sorted.slice(1)) {
        if (a - end > gap) { gap = a - end; after = [end, a]; }
        end = Math.max(end, b);
    }
    const last = start + TURN - end;
    if (Math.max(gap, last) < 1e-6) return [0, TURN];
    return last >= gap ? [start, end] : [after[1], after[0] + TURN];
}

// The axes of an AXIS2_PLACEMENT_3D.
export function frameOf(graph, k) {
    if (k < 0) return frame([0, 0, 0]);
    const read = (at) => valuesOf(textOf(graph, at));
    const [, at, axis, towards] = read(k);
    const [point, z, x] = [at, axis, towards].map((value) => { const place = value ? graph.indexOf(value.ref) : -1; return place < 0 ? null : read(place)[1]; });
    return frame(point || [0, 0, 0], z, x);
}

export function boundsOf(graph, reach, newStamp) {
    const { bytes, names, kinds, starts, ends, indexOf } = graph;
    const kindOf = (k) => names[kinds[k]];
    const read = (k) => valuesOf(textOf(graph, k));
    const to = (value) => (value?.ref === undefined ? -1 : indexOf(value.ref) ?? -1);
    const pointKind = names.indexOf('CARTESIAN_POINT');

    // The three numbers in a CARTESIAN_POINT, from its bytes: there are
    // hundreds of thousands of them.
    const spot = [0, 0, 0];
    function pointAt(k) {
        let at = starts[k];
        const end = ends[k];
        while (at < end && bytes[at] !== 39) at++;
        do { at = bytes.indexOf(39, at + 1) + 1; } while (bytes[at] === 39);
        while (at < end && bytes[at] !== 40) at++;
        at++;
        spot[0] = spot[1] = spot[2] = 0;
        for (let n = 0; n < 3; n++) {
            while (bytes[at] <= 32) at++;
            let digits = 0;
            let scale = 0;
            let dotted = false;
            const minusSign = bytes[at] === 45;
            if (minusSign || bytes[at] === 43) at++;
            for (; at < end; at++) {
                const c = bytes[at];
                if (c >= 48 && c <= 57) { digits = digits * 10 + c - 48; if (dotted) scale--; } else if (c === 46) dotted = true; else break;
            }
            if (bytes[at] === 69 || bytes[at] === 101) {
                let power = 0;
                at++;
                const down = bytes[at] === 45;
                if (down || bytes[at] === 43) at++;
                while (bytes[at] >= 48 && bytes[at] <= 57) power = power * 10 + bytes[at++] - 48;
                scale += down ? -power : power;
            }
            const value = scale < 0 ? digits / 10 ** -scale : digits * 10 ** scale;
            spot[n] = minusSign ? -value : value;
            while (at < end && bytes[at] !== 44 && bytes[at] !== 41) at++;
            if (bytes[at] === 41) break;
            at++;
        }
        return spot;
    }

    const ROUND = { CIRCLE: [1], ELLIPSE: [1], CYLINDRICAL_SURFACE: [1], CONICAL_SURFACE: [1], SPHERICAL_SURFACE: [1], TOROIDAL_SURFACE: [1, 2], DEGENERATE_TOROIDAL_SURFACE: [1, 2] };
    const rounded = Uint8Array.from(names, (name) => (ROUND[name] ? 1 : 0));

    // A box that surely holds what `from` is made of: around all its points,
    // and as much more as its greatest radius. OpenCascade's own boxes are up
    // to a twelfth wider than what is round.
    function roughBox(from) {
        const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
        let grow = 0;
        newStamp();
        reach(from, (k) => {
            const kind = kinds[k];
            if (kind === pointKind) {
                const p = pointAt(k);
                for (let n = 0; n < 3; n++) { if (p[n] < box[n]) box[n] = p[n]; if (p[n] > box[n + 3]) box[n + 3] = p[n]; }
                return false;
            }
            if (rounded[kind]) {
                const values = read(k);
                const radius = kindOf(k) === 'ELLIPSE' ? Math.max(values[2], values[3]) : ROUND[kindOf(k)].reduce((sum, n) => sum + Math.abs(values[n + 1] || 0), 0);
                if (radius > grow) grow = radius;
            }
        });
        return box.map((x, n) => (n < 3 ? x - 1.09 * grow : x + 1.09 * grow));
    }
    const roughs = new Map();
    function rough({ item, parts }) {
        if (!roughs.has(item)) roughs.set(item, roughBox(parts));
        return roughs.get(item);
    }

    const pointOf = (k) => (k >= 0 && kinds[k] === pointKind ? [...pointAt(k)] : [0, 0, 0]);
    const frameAt = (k) => frameOf(graph, k);
    // A B-spline curve's degree, points and knots, from a record of one kind
    // or of several, or null where its knots aren't given.
    function splineCurve(k) {
        const values = read(k);
        const parts = values[0]?.kind ? Object.fromEntries(values.map((part) => [part.kind, part.values])) : null;
        const [degree, points] = parts ? parts.B_SPLINE_CURVE || [] : [values[1], values[2]];
        const [times, at] = parts ? parts.B_SPLINE_CURVE_WITH_KNOTS || [] : [values[6], values[7]];
        const weights = parts?.RATIONAL_B_SPLINE_CURVE?.[0];
        if (!Array.isArray(points)) return null;
        const poles = points.map((ref, n) => [...pointOf(to(ref)), weights?.[n] || 1]);
        if (!Array.isArray(times) || !Array.isArray(at) || times.length !== at.length) return { poles };
        const knots = times.flatMap((many, n) => Array(Math.min(many, degree + 1)).fill(at[n]));
        return knots.length === poles.length + degree + 1 ? { degree, knots, poles, breaks: at } : { poles };
    }

    // An edge: { reaches, samples }, `samples` being points along it, from its
    // start to its end.
    const edges = new Map();
    function edgeOf(k) {
        if (edges.has(k)) return edges.get(k);
        const made = readEdge(k);
        edges.set(k, made);
        return made;
    }
    function readEdge(k) {
        const [, from, end, curve, same] = read(k);
        const [p, q] = [from, end].map((v) => pointOf(to(v) >= 0 ? to(read(to(v))[1]) : -1));
        const straight = { reaches: [pointsReach([p, q])], samples: [p, q] };
        let on = to(curve);
        if (on >= 0 && /^(SURFACE_CURVE|SEAM_CURVE|INTERSECTION_CURVE)$/.test(kindOf(on))) on = to(read(on)[1]);
        if (on < 0) return straight;
        const kind = kindOf(on);
        const closed = Math.hypot(...minus(p, q)) < 1e-9;
        const backwards = same?.text === '.F.';
        if (kind === 'CIRCLE' || kind === 'ELLIPSE') {
            const [, at, a, second] = read(on);
            const b = kind === 'CIRCLE' ? a : second;
            const axes = frameAt(to(at));
            const angle = (v) => { const d = minus(v, axes.at); return Math.atan2(dot(d, axes.y) / b, dot(d, axes.x) / a); };
            let [t0, t1] = [angle(p), angle(q)];
            if (backwards) [t0, t1] = [t1, t0];
            t1 = closed ? t0 + TURN : t0 + (inTurn(t1 - t0) || TURN);
            const steps = Math.max(2, Math.ceil((t1 - t0) / 0.2));
            const samples = Array.from({ length: steps + 1 }, (_, n) => { const t = t0 + ((t1 - t0) * n) / steps; return place(axes, a * Math.cos(t), b * Math.sin(t)); });
            return { reaches: [arcReach(axes, a, b, t0, t1)], samples: backwards ? samples.reverse() : samples };
        }
        if (/B_SPLINE_CURVE/.test(kind)) {
            const spline = splineCurve(on);
            if (!spline) return straight;
            if (!spline.knots) return { reaches: [pointsReach(spline.poles)], samples: spline.poles };
            const made = splineEdge(spline, p, q, closed);
            return backwards ? { ...made, samples: made.samples.reverse() } : made;
        }
        return straight;
    }
    // OpenCascade goes along a spline in twice as many steps as its degree
    // for each stretch between knots, puts a box around those points and half
    // as much again as they are off their chords, and cuts it to the box of
    // the points that shape it.
    function splineEdge(spline, p, q, closed) {
        const { degree, breaks, poles } = spline;
        let [low, high] = [breaks[0], breaks.at(-1)];
        const far = (a, b) => Math.hypot(...minus(a, b));
        const size = far(splineAt(spline, low), splineAt(spline, high)) + far(p, q) || 1;
        const ends = [splineAt(spline, low), splineAt(spline, high)];
        const whole = Math.min(far(ends[0], p) + far(ends[1], q), far(ends[0], q) + far(ends[1], p)) < size * 1e-4;
        if (!whole && !closed) {
            // Only part of it: from where one end is nearest to the other's.
            const steps = Math.min(400, breaks.length * degree * 4);
            const nearest = (to) => {
                let best = low;
                let least = Infinity;
                for (let n = 0; n <= steps; n++) { const t = low + ((high - low) * n) / steps; const d = far(splineAt(spline, t), to); if (d < least) { least = d; best = t; } }
                return best;
            };
            [low, high] = [nearest(p), nearest(q)].sort((a, b) => a - b);
            if (!(high > low)) [low, high] = [breaks[0], breaks.at(-1)];
        }
        const samples = [];
        let off = 0;
        const stops = [low, ...breaks.filter((t) => t > low && t < high), high];
        for (let n = 0; n + 1 < stops.length; n++) {
            let last = splineAt(spline, stops[n]);
            samples.push(last);
            const step = (stops[n + 1] - stops[n]) / (2 * degree);
            for (let m = 0; m < degree; m++) {
                const middle = splineAt(spline, stops[n] + step * (2 * m + 1));
                const next = splineAt(spline, stops[n] + step * (2 * m + 2));
                off = Math.max(off, far(middle, plus(last, next).map((x) => x / 2)));
                samples.push(middle, next);
                last = next;
            }
        }
        const loose = pointsReach(samples, 1.5 * off);
        const tight = whole || closed ? pointsReach(poles) : loose;
        return {
            samples,
            reaches: [(w) => { const [a, b] = [loose(w), tight(w)]; return [Math.max(a[0], b[0]), Math.min(a[1], b[1])]; }],
        };
    }

    // What a face's box goes around: `sure`, and where it is on a spline,
    // `closer()`, which reaches no further than `most`.
    function faceReaches(k) {
        const values = read(k);
        const [bounds, surface, outwards] = values.slice(1);
        const own = [];
        // The same edges as they are gone along, with the face on the left as
        // seen from the side that its surface faces.
        const paths = [];
        for (const bound of bounds || []) {
            const loop = to(bound) >= 0 ? to(read(to(bound))[1]) : -1;
            if (loop < 0) continue;
            const [, first] = read(loop);
            if (kindOf(loop) === 'POLY_LOOP') { const points = first.map((ref) => pointOf(to(ref))); own.push({ reaches: [pointsReach(points)], samples: points }); continue; }
            if (!Array.isArray(first)) continue;
            const turned = (read(to(bound))[2]?.text === '.F.') !== (outwards?.text === '.F.');
            const path = [];
            for (const ref of first) {
                const [, , , edge, forward] = to(ref) >= 0 ? read(to(ref)) : [];
                if (to(edge) < 0 || kindOf(to(edge)) !== 'EDGE_CURVE') continue;
                const made = edgeOf(to(edge));
                own.push(made);
                path.push((forward?.text === '.F.') !== turned ? [...made.samples].reverse() : made.samples);
            }
            // Against the way that the loop is written, its edges come the other way around.
            if (path.length) paths.push((turned ? path.reverse() : path).flat());
        }
        const around = own.flatMap((edge) => edge.reaches);
        const on = to(surface);
        const kind = on >= 0 ? kindOf(on) : '';
        if (/B_SPLINE_SURFACE|BEZIER_SURFACE/.test(kind)) {
            const spline = splineSurface(on);
            if (!spline) return { sure: around };
            // The points that shape all of it reach furthest, but not all may
            // count for the face's own part, and finding that part takes a
            // while.
            return { sure: around, most: pointsReach(spline.poles.flat()), closer: () => pointsReach(shaping(spline, paths)) };
        }
        if (!rounded[kinds[on]]) return { sure: around };
        const [, at, radius, second] = read(on);
        const axes = frameAt(to(at));
        const local = (v) => { const d = minus(v, axes.at); return [dot(d, axes.x), dot(d, axes.y), dot(d, axes.z)]; };
        // The angles around the axis that the face's edges go through.
        const turns = own.map(({ samples }) => {
            let last = null;
            let [least, most] = [Infinity, -Infinity];
            for (const sample of samples) {
                const [x, y] = local(sample);
                if (Math.hypot(x, y) < radius * 1e-7) continue;
                let t = Math.atan2(y, x);
                if (last !== null) t = last + ((((t - last + Math.PI) % TURN) + TURN) % TURN) - Math.PI;
                last = t;
                least = Math.min(least, t);
                most = Math.max(most, t);
            }
            return [least, most];
        }).filter(([least]) => least < Infinity);
        const [from, until] = together(turns);
        // How far the edges go around the axis altogether, and how much of the
        // surface is on their left: one that goes around once has a pole or
        // the tip of a cone on its left, and one around the outside of a hole
        // has all the rest.
        let about = 0;
        let left = 0;
        for (const path of paths) {
            let was = null;
            for (const sample of path) {
                const [x, y, z] = local(sample);
                const now = Math.hypot(x, y) < radius * 1e-7 ? null : Math.atan2(y, x);
                if (was !== null && now !== null) { const by = inTurn(now - was + Math.PI) - Math.PI; about += by; left -= (by * z) / radius; }
                if (now !== null) was = now;
            }
        }
        const pole = Math.abs(about) > Math.PI ? Math.sign(about) : 0;
        const heights = own.flatMap(({ samples }) => samples.map(local));
        const level = (h) => ({ ...axes, at: place(axes, 0, 0, h) });
        const ring = (r, h) => arcReach(level(h), r, r, from, until);
        if (/CYLINDRICAL|CONICAL/.test(kind)) {
            if (!heights.length) return { sure: around };
            const sure = [];
            const [low, high] = [Math.min(...heights.map((p) => p[2])), Math.max(...heights.map((p) => p[2]))];
            const at = (h) => (kind === 'CYLINDRICAL_SURFACE' ? radius : heights.reduce((best, p) => (Math.abs(p[2] - h) < Math.abs(best[2] - h) ? p : best)));
            if (kind === 'CONICAL_SURFACE' && pole) sure.push(pointsReach([place(axes, 0, 0, -radius / Math.tan(second))]));
            const wide = (h) => { const r = at(h); return Array.isArray(r) ? Math.hypot(r[0], r[1]) : r; };
            return { sure: [...sure, ring(wide(low), low), ring(wide(high), high)] };
        }
        const ball = kind === 'SPHERICAL_SURFACE';
        // From pole to pole.
        const up = ball ? heights.map((p) => Math.asin(Math.max(-1, Math.min(1, p[2] / radius)))) : [];
        const least = up.length ? Math.min(...up) : -Math.PI / 2;
        const most = up.length ? Math.max(...up) : Math.PI / 2;
        if (ball) {
            const out = [];
            const whole = !own.length || (!pole && left < 0);
            const low = whole || pole < 0 ? -Math.PI / 2 : least;
            const high = whole || pole > 0 ? Math.PI / 2 : most;
            if (pole) out.push(pointsReach([place(axes, 0, 0, pole * radius)]));
            for (let n = 0; n <= 24; n++) {
                const v = low + ((high - low) * n) / 24;
                out.push(ring(radius * Math.cos(v), radius * Math.sin(v)));
            }
            if (whole) out.push((w) => { const c = dot(axes.at, w); const r = radius * Math.hypot(...w); return [c - r, c + r]; });
            return { sure: [...around, ...out] };
        }
        // OpenCascade puts rings around a torus at every eighth of its tube.
        const lengthwise = paths.map((path) => {
            let was = null;
            let at = 0;
            let [low, high] = [Infinity, -Infinity];
            for (const sample of path) {
                const [x, y, z] = local(sample);
                const now = Math.atan2(z, Math.hypot(x, y) - radius);
                at = was === null ? now : at + inTurn(now - was + Math.PI) - Math.PI;
                was = now;
                low = Math.min(low, at);
                high = Math.max(high, at);
            }
            return [low, high];
        });
        const [first, last] = together(lengthwise).map((v, k) => Math.floor((v + 1e-9) / (Math.PI / 4)) + k);
        const out = [];
        for (let n = first; n <= last; n++) {
            const slant = n % 2 ? 0.71 : 1;
            const [out1, up] = [[1, 1, 0, -1, -1, -1, 0, 1][n % 8], [0, 1, 1, 1, 0, -1, -1, -1][n % 8]];
            out.push(octagonReach(level(second * slant * up), radius + second * slant * out1, from, until));
        }
        return { sure: out };
    }

    // A B-spline surface: { u, v, poles }, a row of poles for each step along
    // `u`, or null where its knots aren't given.
    function splineSurface(k) {
        const values = read(k);
        const parts = values[0]?.kind ? Object.fromEntries(values.map((part) => [part.kind, part.values])) : null;
        const [first, second, rows] = parts ? parts.B_SPLINE_SURFACE || [] : values.slice(1, 4);
        const [manyU, manyV, atU, atV] = parts ? parts.B_SPLINE_SURFACE_WITH_KNOTS || [] : values.slice(8, 12);
        const weights = parts?.RATIONAL_B_SPLINE_SURFACE?.[0];
        if (!Array.isArray(rows) || !Array.isArray(rows[0])) return null;
        const poles = rows.map((row, i) => row.map((ref, j) => [...pointOf(to(ref)), weights?.[i]?.[j] || 1]));
        const way = (degree, times, breaks, count) => {
            if (!Array.isArray(times) || !Array.isArray(breaks) || times.length !== breaks.length) return null;
            const knots = times.flatMap((many, n) => Array(Math.min(many, degree + 1)).fill(breaks[n]));
            return knots.length === count + degree + 1 ? { degree, times, breaks, knots } : null;
        };
        const [u, v] = [way(first, manyU, atU, poles.length), way(second, manyV, atV, poles[0].length)];
        return { u, v, poles };
    }

    // The points that OpenCascade puts a box around for the part of a surface
    // inside `paths`, lines of points around it: the poles that shape that
    // part, or a grid of points on it where it goes over the line at which the
    // surface meets itself. Each point of a path is looked for on the surface
    // from where the last one was.
    function shaping(spline, paths) {
        const { u, v, poles } = spline;
        if (!u || !v || !paths.length) return poles.flat();
        const low = [u.breaks[0], v.breaks[0]];
        const long = [u.breaks.at(-1) - low[0], v.breaks.at(-1) - low[1]];
        const far = (a, b) => Math.hypot(...minus(a, b));
        const seeds = [];
        for (let i = 0; i <= 12; i++) for (let j = 0; j <= 12; j++) { const at = [low[0] + (long[0] * i) / 12, low[1] + (long[1] * j) / 12]; seeds.push({ at, point: surfaceAt(spline, ...at).point }); }
        const size = seeds.reduce((most, { point }) => Math.max(most, far(point, seeds[0].point)), 0);
        const nearest = (p) => seeds.reduce((best, seed) => (far(seed.point, p) < far(best.point, p) ? seed : best)).at;
        // Whether the surface meets itself going along `u`, and along `v`.
        const meets = [0, 1].map((n) => [0, 1 / 3, 1].every((share) => {
            const [a, b] = [0, 1].map((side) => surfaceAt(spline, ...[0, 1].map((k) => low[k] + long[k] * (k === n ? side : share))).point);
            return far(a, b) < size * 1e-6;
        }));
        const within = (x, n) => {
            const by = (x - low[n]) / long[n];
            return low[n] + long[n] * (meets[n] && (by < 0 || by > 1) ? by - Math.floor(by) : Math.min(1, Math.max(0, by)));
        };
        const settle = (p, start) => {
            let at = start;
            let off = Infinity;
            for (let n = 0; n < 12; n++) {
                const { point, du, dv } = surfaceAt(spline, ...at);
                const to = minus(p, point);
                off = Math.hypot(...to);
                const [a, b, c] = [dot(du, du), dot(du, dv), dot(dv, dv)];
                const [e, f] = [dot(du, to), dot(dv, to)];
                const by = a * c - b * b;
                if (!(Math.abs(by) > 1e-30)) break;
                const next = [within(at[0] + (e * c - f * b) / by, 0), within(at[1] + (f * a - e * b) / by, 1)];
                const still = Math.abs(next[0] - at[0]) < 1e-10 * long[0] && Math.abs(next[1] - at[1]) < 1e-10 * long[1];
                at = next;
                if (still) break;
            }
            return { at, off };
        };
        const least = [Infinity, Infinity];
        const most = [-Infinity, -Infinity];
        // How far the paths go around the surface, each way.
        const about = [0, 0];
        for (const path of paths) {
            let last = null;
            const at = [0, 0];
            const box = [[Infinity, -Infinity], [Infinity, -Infinity]];
            for (const p of path) {
                let found = last && settle(p, last);
                if (!found || found.off > size * 1e-4) found = settle(p, nearest(p));
                for (const n of [0, 1]) {
                    let by = last ? found.at[n] - last[n] : 0;
                    if (meets[n] && Math.abs(by) > long[n] / 2) by -= Math.sign(by) * long[n];
                    at[n] = last ? at[n] + by : found.at[n];
                    about[n] += by;
                    box[n] = [Math.min(box[n][0], at[n]), Math.max(box[n][1], at[n])];
                }
                last = found.at;
            }
            for (const n of [0, 1]) {
                let [from, to] = box[n];
                const slack = long[n] * 1e-7;
                if (meets[n] && from < low[n] - slack) { from += long[n]; to += long[n]; }
                if (meets[n] && from >= low[n] + long[n] - slack) { from -= long[n]; to -= long[n]; }
                least[n] = Math.min(least[n], from);
                most[n] = Math.max(most[n], to);
            }
        }
        // Around once, the face goes on to the end on its left, and OpenCascade
        // starts it from the line where the surface meets itself.
        const once = [0, 1].map((n) => Math.round(about[n] / long[n]));
        for (const [n, other, up] of [[0, 1, 1], [1, 0, -1]]) {
            if (Math.abs(once[n]) !== 1) continue;
            [least[n], most[n]] = [low[n], low[n] + long[n]];
            if (once[n] === up) most[other] = low[other] + long[other]; else least[other] = low[other];
            break;
        }
        // Next to a knot is on it.
        const snap = ({ breaks }, t) => breaks.find((k) => Math.abs(k - t) < 1e-7 * (breaks.at(-1) - breaks[0])) ?? t;
        if ([0, 1].every((n) => least[n] > low[n] - long[n] * 1e-6 && most[n] < low[n] + long[n] * (1 + 1e-6))) {
            const [a, b] = polesBetween(u, poles.length, snap(u, least[0]), snap(u, most[0]));
            const [c, d] = polesBetween(v, poles[0].length, snap(v, least[1]), snap(v, most[1]));
            return poles.slice(a, b + 1).flatMap((row) => row.slice(c, d + 1));
        }
        const [many, much] = [u, v].map(({ degree, breaks }) => Math.min(50, 2 * (degree + 1) * (breaks.length - 1)));
        const out = [];
        for (let i = 0; i < many; i++) for (let j = 0; j < much; j++) out.push(surfaceAt(spline, within(least[0] + ((most[0] - least[0]) * i) / (many - 1), 0), within(least[1] + ((most[1] - least[1]) * j) / (much - 1), 1)).point);
        return out;
    }

    const isFace = Uint8Array.from(names, (name) => (/^(ADVANCED_FACE|FACE_SURFACE)$/.test(name) ? 1 : 0));
    const shapes = new Map();
    // An item's faces, each with a box around it, and what its own box goes
    // around once that is wanted.
    function facesIn({ item, parts }) {
        if (shapes.has(item)) return shapes.get(item);
        const faces = [];
        newStamp();
        reach(parts, (k) => { if (!isFace[kinds[k]]) return; faces.push(k); return false; });
        const made = faces.map((k) => ({ k, box: roughBox([k]), reaches: null }));
        shapes.set(item, made);
        return made;
    }

    // How far a box reaches along `w`, up (`sign` 1) or down (-1).
    const endOf = (box, w, sign) => {
        let sum = 0;
        for (let n = 0; n < 3; n++) sum += Math.max(sign * box[n] * w[n], sign * box[n + 3] * w[n]);
        return sum;
    };
    const along = (one, row) => one.matrix.slice(row * 4, row * 4 + 3);
    // How far a placed item reaches along the design's axis `row`, up or down,
    // where that is further than `best`.
    const exact = (one, row, sign, best) => {
        const w = along(one, row);
        const at = sign * one.matrix[row * 4 + 3];
        const end = (reachOf) => { const [least, most] = reachOf(w); return at + (sign > 0 ? most : -least); };
        let far = best;
        for (const { face, to } of facesIn(one).map((face) => ({ face, to: at + endOf(face.box, w, sign) })).sort((a, b) => b.to - a.to)) {
            if (to <= far) break;
            if (!face.reaches) { try { face.reaches = faceReaches(face.k); } catch { face.reaches = { sure: [] }; } }
            const { reaches } = face;
            for (const reachOf of reaches.sure) far = Math.max(far, end(reachOf));
            if (!reaches.most || end(reaches.most) <= far) continue;
            reaches.shaped ??= reaches.closer();
            far = Math.max(far, end(reaches.shaped));
        }
        return far;
    };
    const roughly = (one, row, sign) => sign * one.matrix[row * 4 + 3] + endOf(rough(one), along(one, row), sign);

    // The mean of each root's length, width and height, in the matrices'
    // unit. Only the shapes that may stand furthest out are looked at
    // closely, which are few. `places` are { item, parts, root, matrix }, and
    // `boxes` { root, box } around anything else.
    return (places, roots, boxes = []) => Array.from({ length: roots }, (_, root) => {
        const own = places.filter((one) => one.root === root);
        if (!own.length) return 0;
        const furthest = (row, sign) => {
            let best = boxes.reduce((far, { root: of, box }) => (of === root ? Math.max(far, sign * box[sign > 0 ? row + 3 : row]) : far), -Infinity);
            for (const { one, to } of own.map((one) => ({ one, to: roughly(one, row, sign) })).sort((a, b) => b.to - a.to)) {
                if (to <= best) break;
                best = exact(one, row, sign, best);
            }
            return best;
        };
        const sizes = [0, 1, 2].map((row) => furthest(row, 1) + furthest(row, -1));
        const mean = (sizes[0] + sizes[1] + sizes[2]) / 3;
        return Number.isFinite(mean) ? mean : 0;
    });
}

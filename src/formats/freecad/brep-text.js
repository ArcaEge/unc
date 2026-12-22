// OpenCascade's BREP text: locations, curves and edges.

import { IDENTITY, apply, invert, multiply } from './matrices.js';

// A BREP text file is a set of numbered tables (locations, curves, surfaces,
// triangulations) and then the shapes, each written as its geometry lines, a
// line of seven flags and the list of its sub-shapes. Only what drawing
// edges takes is read: the locations, the 3D curves, and each edge's curve,
// parameter range and placement.

class Tokens {
    constructor(text) { this.items = text.split(/\s+/).filter(Boolean); this.at = 0; }
    next() { return this.items[this.at++]; }
    num() { return Number(this.next()); }
    nums(n) { const out = []; for (let k = 0; k < n; k++) out.push(this.num()); return out; }
}

function readLocations(tokens, count) {
    const locations = [IDENTITY];
    for (let k = 1; k <= count; k++) {
        const type = tokens.num();
        if (type === 1) {
            locations.push(tokens.nums(12));
        } else {
            let m = IDENTITY;
            for (;;) {
                const index = tokens.num();
                if (!index) break;
                const power = tokens.num();
                const base = locations[index] || IDENTITY;
                const step = power < 0 ? invert(base) : base;
                for (let p = 0; p < Math.abs(power); p++) m = multiply(m, step);
            }
            locations.push(m);
        }
    }
    return locations;
}

// One 3D curve, as a function of its parameter (and its natural range for
// the closed ones), or null for a kind this reader doesn't evaluate.
function readCurve(tokens) {
    const type = tokens.num();
    const axis = () => ({ p: tokens.nums(3), n: tokens.nums(3), x: tokens.nums(3), y: tokens.nums(3) });
    const at = (a, u, v) => [0, 1, 2].map((i) => a.p[i] + u * a.x[i] + v * a.y[i]);
    switch (type) {
    case 1: {
        const p = tokens.nums(3);
        const d = tokens.nums(3);
        return { kind: 'line', point: (t) => [0, 1, 2].map((i) => p[i] + t * d[i]) };
    }
    case 2: {
        const a = axis();
        const r = tokens.num();
        return { kind: 'conic', point: (t) => at(a, r * Math.cos(t), r * Math.sin(t)) };
    }
    case 3: {
        const a = axis();
        const [major, minor] = tokens.nums(2);
        return { kind: 'conic', point: (t) => at(a, major * Math.cos(t), minor * Math.sin(t)) };
    }
    case 4: {
        const a = axis();
        const focal = tokens.num();
        return { kind: 'free', point: (t) => at(a, (t * t) / (4 * focal), t) };
    }
    case 5: {
        const a = axis();
        const [major, minor] = tokens.nums(2);
        return { kind: 'free', point: (t) => at(a, major * Math.cosh(t), minor * Math.sinh(t)) };
    }
    case 6: {
        const rational = tokens.num() === 1;
        const degree = tokens.num();
        const poles = [];
        for (let k = 0; k <= degree; k++) poles.push([...tokens.nums(3), rational ? tokens.num() : 1]);
        return { kind: 'free', point: (t) => bezier(poles, t) };
    }
    case 7: {
        const rational = tokens.num() === 1;
        const periodic = tokens.num() === 1;
        const degree = tokens.num();
        const poleCount = tokens.num();
        const knotCount = tokens.num();
        const poles = [];
        for (let k = 0; k < poleCount; k++) poles.push([...tokens.nums(3), rational ? tokens.num() : 1]);
        const knots = [];
        const mults = [];
        for (let k = 0; k < knotCount; k++) { knots.push(tokens.num()); mults.push(tokens.num()); }
        const spline = bspline(poles, knots, mults, degree, periodic);
        return { kind: 'free', spans: knots.length - 1, point: spline };
    }
    case 8: {
        tokens.nums(2);
        return readCurve(tokens);
    }
    case 9: {
        const offset = tokens.num();
        const direction = tokens.nums(3);
        const basis = readCurve(tokens);
        if (!basis) return null;
        return { kind: 'free', spans: basis.spans, point: (t) => {
            const h = 1e-6;
            const a = basis.point(t - h);
            const b = basis.point(t + h);
            const tangent = [0, 1, 2].map((i) => b[i] - a[i]);
            const side = [
                tangent[1] * direction[2] - tangent[2] * direction[1],
                tangent[2] * direction[0] - tangent[0] * direction[2],
                tangent[0] * direction[1] - tangent[1] * direction[0],
            ];
            const length = Math.hypot(...side) || 1;
            const p = basis.point(t);
            return [0, 1, 2].map((i) => p[i] + (offset * side[i]) / length);
        } };
    }
    default:
        return null;
    }
}

function bezier(poles, t) {
    const work = poles.map(([x, y, z, w]) => [x * w, y * w, z * w, w]);
    for (let level = work.length - 1; level > 0; level--) {
        for (let k = 0; k < level; k++) {
            for (let i = 0; i < 4; i++) work[k][i] = (1 - t) * work[k][i] + t * work[k + 1][i];
        }
    }
    const [x, y, z, w] = work[0];
    return [x / w, y / w, z / w];
}

// A B-spline as OpenCascade stores it: distinct knots with multiplicities.
// A periodic one is unrolled the way OpenCascade's BSplCLib does: degree + 1
// - (first multiplicity) knots carried over from each end, and the poles
// taken round again.
function bspline(poles, knots, mults, degree, periodic) {
    const flat = [];
    knots.forEach((knot, k) => { for (let m = 0; m < mults[k]; m++) flat.push(knot); });
    let unrolled = poles;
    if (periodic) {
        const period = knots[knots.length - 1] - knots[0];
        const extra = Math.max(0, degree + 1 - mults[0]);
        const inner = flat.slice(0, flat.length - mults[mults.length - 1]);
        const before = inner.slice(inner.length - extra).map((u) => u - period);
        const after = flat.slice(mults[0], mults[0] + extra).map((u) => u + period);
        flat.unshift(...before);
        flat.push(...after);
        const count = flat.length - degree - 1;
        unrolled = Array.from({ length: count }, (_, j) => poles[j % poles.length]);
    }
    const homogeneous = unrolled.map(([x, y, z, w]) => [x * w, y * w, z * w, w]);
    const last = homogeneous.length - 1;
    return (t) => {
        let span = degree;
        while (span < last && flat[span + 1] <= t) span++;
        const d = [];
        for (let j = 0; j <= degree; j++) d.push([...homogeneous[Math.min(last, Math.max(0, span - degree + j))]]);
        for (let r = 1; r <= degree; r++) {
            for (let j = degree; j >= r; j--) {
                const i = span - degree + j;
                const left = flat[i];
                const right = flat[i + degree + 1 - r];
                const alpha = right === left ? 0 : (t - left) / (right - left);
                for (let c = 0; c < 4; c++) d[j][c] = (1 - alpha) * d[j - 1][c] + alpha * d[j][c];
            }
        }
        const [x, y, z, w] = d[degree];
        return [x / w, y / w, z / w];
    };
}

// The section headers, so the tables this reader doesn't need (2D curves,
// polygons, surfaces, triangulations) can be stepped over whole.
const SECTIONS = ['Locations', 'Curve2ds', 'Curves', 'Polygon3D', 'PolygonOnTriangulations', 'Surfaces', 'Triangulations', 'TShapes'];

// Every edge in a BREP text, as a list of points along it (in millimetres,
// placed), one list per edge. Binary BREP isn't read.
export function readBrepEdges(source) {
    const lines = source.split(/\r?\n/);
    const starts = {};
    lines.forEach((line, k) => {
        const match = line.match(/^(\w+) (\d+)\s*$/);
        if (match && SECTIONS.includes(match[1]) && !(match[1] in starts)) starts[match[1]] = { line: k, count: Number(match[2]) };
    });
    if (!starts.TShapes) throw new Error('not a BREP text file');
    const block = (name) => {
        const start = starts[name];
        if (!start) return null;
        const following = SECTIONS.map((s) => starts[s]?.line).filter((l) => l > start.line);
        const end = following.length ? Math.min(...following) : lines.length;
        return new Tokens(lines.slice(start.line + 1, end).join(' '));
    };

    const locations = starts.Locations ? readLocations(block('Locations'), starts.Locations.count) : [IDENTITY];
    const curves = [null];
    if (starts.Curves) {
        const tokens = block('Curves');
        for (let k = 0; k < starts.Curves.count; k++) {
            const before = tokens.at;
            const curve = readCurve(tokens);
            curves.push(curve);
            // An unknown kind leaves the rest unreadable.
            if (!curve && tokens.at === before + 1) break;
        }
    }

    // The shapes, written last first: the k-th written is number count - k.
    const count = starts.TShapes.count;
    const shapes = new Array(count + 1);
    let k = starts.TShapes.line + 1;
    for (let written = 0; written < count && k < lines.length; written++) {
        while (k < lines.length && !lines[k].trim()) k++;
        const type = lines[k++].trim();
        const geometry = [];
        while (k < lines.length && !/^\s*[01]{7}\s*$/.test(lines[k])) geometry.push(lines[k++]);
        k++;
        const subs = [];
        for (let done = false; k < lines.length && !done; k++) {
            const parts = lines[k].trim().split(/\s+/).filter(Boolean);
            for (let p = 0; p < parts.length; p++) {
                if (parts[p] === '*') { done = true; break; }
                subs.push({ index: Math.abs(Number(parts[p])), location: Number(parts[++p]) });
            }
        }
        const shape = { type, subs };
        if (type === 'Ed') {
            for (const line of geometry.slice(1)) {
                const t = line.trim().split(/\s+/).map(Number);
                if (t[0] === 1) { shape.curve = { index: t[1], location: t[2], first: t[3], last: t[4] }; break; }
            }
        }
        shapes[count - written] = shape;
    }
    // The root shape and its location follow the table.
    let root = null;
    for (; k < lines.length; k++) {
        const match = lines[k].trim().match(/^[+\-]?(\d+)\s+(\d+)/);
        if (match) { root = { index: Number(match[1]), location: Number(match[2]) }; break; }
    }
    if (!root) return [];

    const edges = [];
    const seen = new Set();
    const walk = (index, matrix, path) => {
        const shape = shapes[index];
        if (!shape) return;
        if (shape.type === 'Ed') {
            const key = `${index}@${path}`;
            if (seen.has(key) || !shape.curve) return;
            seen.add(key);
            const curve = curves[shape.curve.index];
            if (!curve) return;
            const placed = multiply(matrix, locations[shape.curve.location] || IDENTITY);
            edges.push(sample(curve, shape.curve.first, shape.curve.last).map((point) => apply(placed, point)));
            return;
        }
        for (const sub of shape.subs) {
            walk(sub.index, multiply(matrix, locations[sub.location] || IDENTITY), sub.location ? `${path}/${sub.location}` : path);
        }
    };
    walk(root.index, locations[root.location] || IDENTITY, String(root.location));
    return edges;
}

// Points along a curve: two for a line, enough for a smooth circle or arc,
// and several per span for a free-form curve.
function sample(curve, first, last) {
    let count = 1;
    if (curve.kind === 'conic') count = Math.max(8, Math.ceil((Math.abs(last - first) / (2 * Math.PI)) * 72));
    else if (curve.kind === 'free') count = Math.min(4096, Math.max(24, (curve.spans || 1) * 8));
    const along = (pieces) => Array.from({ length: pieces + 1 }, (_, s) => curve.point(first + ((last - first) * s) / pieces));
    const points = along(count);
    if (count <= 400) return points;
    // One of many spans takes only the points it bends enough to need (one
    // for each 7.5 degrees), but as many as that is: a thread's edge goes
    // round dozens of times.
    const needed = Math.min(count, Math.max(400, Math.ceil(turning(points) / (Math.PI / 24))));
    return needed < count ? along(needed) : points;
}

// The angle a run of points turns through in all.
function turning(points) {
    let turned = 0;
    let before = null;
    for (let k = 1; k < points.length; k++) {
        const way = points[k].map((x, i) => x - points[k - 1][i]);
        const size = Math.hypot(...way);
        if (!(size > 0)) continue;
        const unit = way.map((x) => x / size);
        if (before) turned += Math.acos(Math.max(-1, Math.min(1, unit.reduce((sum, x, i) => sum + x * before[i], 0))));
        before = unit;
    }
    return turned;
}

// What a picked edge, sketch curve or outline is. Points are [x, y, z].

import { add, angleBetween, at, cross, distance, divide, dot, length, lengthSq, scale, sub, unit } from '../core/vectors.js';

// The centre of the circle through three points, or null when they line up.
function circumcenter(a, b, c) {
    const ab = sub(b, a);
    const ac = sub(c, a);
    const n = cross(ab, ac);
    if (lengthSq(n) < 1e-10 * lengthSq(ab) * lengthSq(ac)) return null;
    const sum = add(scale(cross(n, ab), lengthSq(ac)), scale(cross(ac, n), lengthSq(ab)));
    return add(a, divide(sum, 2 * lengthSq(n)));
}

// The point of the line through a and b nearest p.
function onLine(a, b, p) {
    const along = sub(b, a);
    const t = dot(along, sub(p, a)) / dot(along, along);
    return add(scale(along, t), a);
}

// A curve given as straight pieces ([from, to]) in order: a line, a circle,
// an arc or a free curve, with the sizes CAD programs show for each. Curves
// come as short straight pieces, so circles and arcs are recognised by
// fitting a circle.
export function describeCurve(segments) {
    const points = [segments[0][0], ...segments.map((segment) => segment[1])];
    const total = segments.reduce((sum, [a, b]) => sum + distance(a, b), 0);
    const first = points[0];
    const last = points[points.length - 1];
    const span = distance(first, last);
    const near = Math.max(total * 2e-3, 1e-6);
    if (span > near && points.every((p) => distance(onLine(first, last, p), p) < near)) {
        return { type: 'Line', length: span, direction: unit(sub(last, first)) };
    }
    if (points.length >= 4) {
        const n = points.length - 1;
        const closed = span < near;
        const center = closed
            ? circumcenter(points[0], points[Math.floor(n / 3)], points[Math.floor((2 * n) / 3)])
            : circumcenter(first, points[Math.floor(n / 2)], last);
        const radius = center && distance(center, first);
        if (center && points.every((p) => Math.abs(distance(p, center) - radius) < radius * 0.01)) {
            if (closed) return { type: 'Circle', radius, center, length: 2 * Math.PI * radius };
            let angle = 0;
            for (let k = 0; k < n; k++) angle += angleBetween(sub(points[k], center), sub(points[k + 1], center));
            return { type: 'Arc', radius, center, angle, length: angle * radius };
        }
    }
    return { type: 'Curve', length: total };
}

// The plane a list of points (x, y, z, x, y, z, ...) lies in, as a point and
// a normal, or null when they don't share one or all line up.
export function planeThrough(values) {
    if (!values || values.length < 9) return null;
    const first = at(values, 0);
    let far = null;
    let reach = 0;
    let size = length(first);
    for (let k = 3; k < values.length; k += 3) {
        const p = at(values, k);
        const d = distance(p, first);
        size = Math.max(size, length(p));
        if (d > reach) { reach = d; far = p; }
    }
    if (!reach) return null;
    const along = divide(sub(far, first), reach);
    let normal = null;
    let wide = 0;
    for (let k = 3; k < values.length; k += 3) {
        const c = cross(along, sub(at(values, k), first));
        const d = length(c);
        if (d > wide) { wide = d; normal = c; }
    }
    // Within what the coordinates' own rounding allows.
    const near = Math.max(reach * 1e-4, size * 1e-6);
    if (wide <= near * 10) return null;
    normal = divide(normal, wide);
    for (let k = 3; k < values.length; k += 3) if (Math.abs(dot(sub(at(values, k), first), normal)) > near) return null;
    return { point: first, normal };
}

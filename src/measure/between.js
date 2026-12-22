// What measuring between two picks gives.
//
// A pick is what describeCurve or describeFace said of it, with its
// `segments` ([from, to] pieces), its `triangles` where it is a face, its
// `surface` (the exact surface, placed as the body is) where the file gives
// one, and { type: 'Point', point } for the end of an edge.

import { angleBetween, cross, distance, dot, length, sub } from '../core/vectors.js';
import { closestBetween } from '../kernels/shared.js';

// { gap, pair, delta } always; the rest null where it doesn't apply:
// axisToAxis (two parallel axes), axisToPlane, planeToPlane, angle (radians)
// and centreToCentre.
export function between(one, two) {
    const flat = (pick) => ({ triangles: pick.triangles || [], segments: pick.segments });
    const found = closestBetween(flat(one), flat(two)) || { gap: 0, pair: [[0, 0, 0], [0, 0, 0]] };
    const { gap, pair } = found;
    const [a, b] = [one.surface, two.surface];
    const parallelAxes = a?.axis && b?.axis && Math.abs(dot(a.axis, b.axis)) > 0.99996;
    const fromAxis = (axis, plane) => (axis?.axis && plane?.kind === 'plane' && Math.abs(dot(axis.axis, plane.normal)) < 1e-4
        ? Math.abs(dot(sub(axis.point, plane.point), plane.normal)) : null);
    let angle = null;
    const way = (pick) => pick.direction || pick.normal;
    if (way(one) && way(two)) {
        angle = angleBetween(way(one), way(two));
        angle = Math.min(angle, Math.PI - angle);
        // A line against a face: the angle to the face, not its normal.
        if (Boolean(one.normal) !== Boolean(two.normal)) angle = Math.PI / 2 - angle;
    }
    const centre = (pick) => pick.center || (pick.type === 'Point' ? pick.point : null);
    return {
        gap,
        pair,
        delta: sub(pair[1], pair[0]),
        axisToAxis: parallelAxes ? length(cross(sub(b.point, a.point), a.axis)) : null,
        axisToPlane: fromAxis(a, b) ?? fromAxis(b, a),
        // Two parallel flat faces: how far apart their planes are.
        planeToPlane: one.normal && two.normal && Math.abs(dot(one.normal, two.normal)) > 0.99996
            ? Math.abs(dot(one.normal, sub(two.centre, one.centre))) : null,
        angle,
        centreToCentre: (one.center || two.center) && centre(one) && centre(two) ? distance(centre(one), centre(two)) : null,
    };
}

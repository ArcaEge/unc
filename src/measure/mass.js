// Volume, centre, area and mass from a body's triangles, in centimetres and
// grams.

import { add, at, cross, dot, lengthSq, scale } from '../core/vectors.js';
import { triangleArea } from './faces.js';

function boxOf(values) {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k + 2 < values.length; k += 3) {
        for (let a = 0; a < 3; a++) {
            min[a] = Math.min(min[a], values[k + a]);
            max[a] = Math.max(max[a], values[k + a]);
        }
    }
    return { min, max };
}

// A mesh's volume and centroid in its own coordinates, treating it as solid
// and evenly dense: the volume-weighted centroid of the tetrahedra its
// triangles make with the origin. That only holds for a closed mesh, so it
// also says whether any edge is used by just one triangle. CAD programs mesh
// each face on its own, so corners are matched by position to find edges.
export function massOf(triangles) {
    const { min, max } = boxOf(triangles);
    const middle = min[0] > max[0] ? [0, 0, 0] : scale(add(min, max), 0.5);
    let reach = 0;
    for (let k = 0; k + 2 < triangles.length; k += 3) {
        reach = Math.max(reach, lengthSq([middle[0] - triangles[k], middle[1] - triangles[k + 1], middle[2] - triangles[k + 2]]));
    }
    const step = (Math.sqrt(reach) || 1) * 1e-5;
    const key = (k) => `${Math.round(triangles[k] / step)},${Math.round(triangles[k + 1] / step)},${Math.round(triangles[k + 2] / step)}`;
    let centroid = [0, 0, 0];
    const edges = new Map();
    let volume = 0;
    for (let k = 0; k + 8 < triangles.length; k += 9) {
        const [a, b, c] = [at(triangles, k), at(triangles, k + 3), at(triangles, k + 6)];
        const v = dot(a, cross(b, c)) / 6;
        volume += v;
        centroid = add(centroid, scale(add(add(a, b), c), v / 4));
        const keys = [key(k), key(k + 3), key(k + 6)];
        for (let e = 0; e < 3; e++) {
            const [p, q] = [keys[e], keys[(e + 1) % 3]];
            if (p === q) continue;
            const edge = p < q ? `${p}|${q}` : `${q}|${p}`;
            edges.set(edge, (edges.get(edge) || 0) + 1);
        }
    }
    let closed = Math.abs(volume) > 1e-12;
    for (const uses of edges.values()) if (uses % 2) { closed = false; break; }
    if (closed) centroid = scale(centroid, 1 / volume);
    return { volume: Math.abs(volume), centroid, closed };
}

// A mesh's surface area.
export function surfaceArea(triangles) {
    let area = 0;
    for (let k = 0; k + 8 < triangles.length; k += 9) area += triangleArea(at(triangles, k), at(triangles, k + 3), at(triangles, k + 6));
    return area;
}

// What some of a design's bodies come to together: the program's own volume
// and area where the file gives them, else the mesh's. `mass(body)` gives
// massOf's answer for a body, for a caller that keeps them.
//
// { volume, area, grams, density, closed, exact, size }: grams and density
// null where the bodies' materials don't say, closed false where a body has
// no volume to give, exact where every volume is the program's own.
export function properties(design, bodies, mass = (body) => massOf(body.triangles)) {
    // Each body's own material where the program gives one, else the design's.
    const densityOf = (body) => body.density || design.material?.density || null;
    const densities = [...new Set(bodies.map(densityOf))];
    let grams = bodies.every(densityOf) ? 0 : null;
    let volume = 0;
    let area = 0;
    let closed = true;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const body of bodies) {
        const solid = mass(body);
        const own = body.volume ?? null;
        closed = closed && (solid.closed || own !== null);
        volume += own ?? solid.volume;
        if (grams !== null) grams += (own ?? solid.volume) * densityOf(body);
        area += body.area ?? surfaceArea(body.triangles);
        const box = boxOf(body.triangles);
        for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], box.min[a]); max[a] = Math.max(max[a], box.max[a]); }
    }
    return {
        volume,
        area,
        grams,
        density: densities.length === 1 ? densities[0] : null,
        closed,
        exact: bodies.every((body) => body.volume != null),
        size: max[0] < min[0] ? null : [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
    };
}

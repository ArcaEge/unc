// What a picked face is. Corners are [x, y, z].

import { add, cross, dot, length, lengthSq, scale, sub } from '../core/vectors.js';

export const triangleArea = (a, b, c) => length(cross(sub(c, b), sub(a, b))) * 0.5;
function triangleNormal(a, b, c) {
    const n = cross(sub(c, b), sub(a, b));
    const size = lengthSq(n);
    return size > 0 ? scale(n, 1 / Math.sqrt(size)) : [0, 0, 0];
}

// A face given as its triangles ([a, b, c]): its area, its middle, and its
// normal where it is flat. Null for a face with no area.
export function describeFace(triangles) {
    let area = 0;
    let sum = [0, 0, 0];
    let centre = [0, 0, 0];
    for (const [a, b, c] of triangles) {
        const own = triangleArea(a, b, c);
        area += own;
        sum = add(sum, scale(triangleNormal(a, b, c), own));
        centre = add(centre, scale(scale(add(add(a, b), c), 1 / 3), own));
    }
    if (!area) return null;
    centre = scale(centre, 1 / area);
    const normal = scale(sum, 1 / (length(sum) || 1));
    // Flat when every piece faces the same way, within half a degree.
    const flat = triangles.every(([a, b, c]) => triangleArea(a, b, c) < area * 1e-9 || dot(triangleNormal(a, b, c), normal) > 0.99996);
    return { area, centre, normal: flat ? normal : null };
}

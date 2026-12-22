// 3x4 matrices: rotation rows with the translation last.

export const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
export function multiply(a, b) {
    const out = new Array(12);
    for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 4; c++) {
            out[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + (c === 3 ? a[r * 4 + 3] : 0);
        }
    }
    return out;
}
// The inverse of a rigid placement, which is all BREP locations are.
export function invert(m) {
    const t = [m[3], m[7], m[11]];
    const out = [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0];
    for (let r = 0; r < 3; r++) out[r * 4 + 3] = -(out[r * 4] * t[0] + out[r * 4 + 1] * t[1] + out[r * 4 + 2] * t[2]);
    return out;
}
const isIdentity = (m) => m.every((v, k) => Math.abs(v - IDENTITY[k]) < 1e-12);
export function apply(m, [x, y, z]) {
    return [m[0] * x + m[1] * y + m[2] * z + m[3], m[4] * x + m[5] * y + m[6] * z + m[7], m[8] * x + m[9] * y + m[10] * z + m[11]];
}
export function applyAll(m, values) {
    if (!m || isIdentity(m)) return values;
    for (let k = 0; k + 2 < values.length; k += 3) values.set(apply(m, [values[k], values[k + 1], values[k + 2]]), k);
    return values;
}
export function rotateAll(m, values) {
    if (!m || isIdentity(m)) return values;
    const r = [...m.slice(0, 3), 0, ...m.slice(4, 7), 0, ...m.slice(8, 11), 0];
    return applyAll(r, values);
}

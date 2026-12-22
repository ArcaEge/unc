// Vectors as [x, y, z], worked in the same order as three.js works its
// Vector3, so measurements agree with one drawn there to the last digit.

export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const lengthSq = (a) => a[0] * a[0] + a[1] * a[1] + a[2] * a[2];
export const length = (a) => Math.sqrt(lengthSq(a));
export const distance = (a, b) => length(sub(a, b));
export const divide = (a, s) => scale(a, 1 / s);
export const unit = (a) => divide(a, length(a) || 1);
export const angleBetween = (a, b) => {
    const denominator = Math.sqrt(lengthSq(a) * lengthSq(b));
    if (denominator === 0) return Math.PI / 2;
    return Math.acos(Math.max(-1, Math.min(1, dot(a, b) / denominator)));
};
export const at = (values, k) => [values[k], values[k + 1], values[k + 2]];

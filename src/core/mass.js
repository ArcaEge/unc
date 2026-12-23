// How much a closed mesh holds, where its middle is and how large it is, to
// tell whether two meshes are of the same thing.

export function massOf(meshes) {
    let volume = 0;
    const centre = [0, 0, 0];
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    // Measured from one of its corners, so a part far from the origin loses
    // nothing.
    const first = meshes.find((t) => t.length);
    const from = first ? [first[0], first[1], first[2]] : [0, 0, 0];
    for (const t of meshes) {
        for (let k = 0; k < t.length; k += 9) {
            const [ax, ay, az] = [t[k] - from[0], t[k + 1] - from[1], t[k + 2] - from[2]];
            const [bx, by, bz] = [t[k + 3] - from[0], t[k + 4] - from[1], t[k + 5] - from[2]];
            const [cx, cy, cz] = [t[k + 6] - from[0], t[k + 7] - from[1], t[k + 8] - from[2]];
            const six = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
            volume += six / 6;
            centre[0] += six * (ax + bx + cx);
            centre[1] += six * (ay + by + cy);
            centre[2] += six * (az + bz + cz);
            for (let j = 0; j < 9; j++) {
                const v = t[k + j];
                if (v < low[j % 3]) low[j % 3] = v;
                if (v > high[j % 3]) high[j % 3] = v;
            }
        }
    }
    return {
        volume,
        centre: centre.map((v, j) => from[j] + (volume ? v / 24 / volume : 0)),
        size: Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]),
    };
}

// The same but for how finely each is drawn. `move` puts the first where the
// second is.
export function sameMass(a, b, move = (p) => p) {
    if (!(a.volume > 0) || !(b.volume > 0)) return false;
    const centre = move(a.centre);
    const off = Math.hypot(...centre.map((v, j) => v - b.centre[j]));
    return Math.abs(a.volume - b.volume) < 0.03 * b.volume && off < 0.01 * b.size;
}

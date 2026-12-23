// Puts a solid's faces, meshed in several parts, together again.

// What a mesh's numbers are kept in, to be handed to a worker or back.
export const buffersOf = (mesh) => [mesh.position.buffer, mesh.index.buffer, ...(mesh.normal ? [mesh.normal.buffer] : [])];

// The faces in a part's meshes that are its own, each [number, face].
export function facesIn(meshes) {
    const out = [];
    for (const mesh of meshes) {
        mesh.numbers.forEach((number, k) => {
            if (number < 0) return;
            const [first, last] = mesh.faces[k];
            const index = mesh.index.subarray(first * 3, last * 3 + 3);
            let [least, most] = [Infinity, -1];
            for (const at of index) { if (at < least) least = at; if (at > most) most = at; }
            out.push([number, { mesh, index, least: most < 0 ? 0 : least, most, color: mesh.faceColors[k] }]);
        });
    }
    return out;
}

// One mesh of the faces, in their order, as OpenCascade gives a whole solid.
export function joined(faces, solid) {
    const corners = faces.reduce((sum, { least, most }) => sum + Math.max(0, most - least + 1), 0);
    const made = {
        position: new Float64Array(corners * 3), normal: new Float64Array(corners * 3),
        index: new Uint32Array(faces.reduce((sum, { index }) => sum + index.length, 0)),
        faces: [], faceColors: faces.map(({ color }) => color), unit: faces[0].mesh.unit, solid,
    };
    let [corner, side] = [0, 0];
    for (const { mesh, index, least, most } of faces) {
        made.position.set(mesh.position.subarray(least * 3, most * 3 + 3), corner * 3);
        if (mesh.normal) made.normal.set(mesh.normal.subarray(least * 3, most * 3 + 3), corner * 3); else made.normal = null;
        for (let k = 0; k < index.length; k++) made.index[side + k] = index[k] - least + corner;
        made.faces.push([side / 3, (side + index.length) / 3 - 1]);
        side += index.length;
        corner += Math.max(0, most - least + 1);
    }
    return solid ? facingOut(made) : made;
}

// OpenCascade turns a solid around that is inside out, which a part of its
// shell can't tell.
function facingOut(mesh) {
    const { position: p, index, normal } = mesh;
    let volume = 0;
    for (let k = 0; k < index.length; k += 3) {
        const [a, b, c] = [index[k] * 3, index[k + 1] * 3, index[k + 2] * 3];
        volume += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) + p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
    }
    if (volume >= 0) return mesh;
    for (let k = 0; k < index.length; k += 3) [index[k + 1], index[k + 2]] = [index[k + 2], index[k + 1]];
    if (normal) for (let k = 0; k < normal.length; k++) normal[k] = -normal[k];
    return mesh;
}

// The faces along which two parts don't meet: those with a side that no other
// face has too, where that of another part's face starts or ends. OpenCascade
// leaves a gap itself now and then, but both its sides are of one part.
export function cracksIn(mesh, faces) {
    const { position, index } = mesh;
    const spots = new Map();
    const spotOf = new Int32Array(position.length / 3);
    const near = new Float32Array(3);
    for (let k = 0; k < spotOf.length; k++) {
        near.set(position.subarray(k * 3, k * 3 + 3));
        const key = `${near[0]},${near[1]},${near[2]}`;
        let spot = spots.get(key);
        if (spot === undefined) { spot = spots.size; spots.set(key, spot); }
        spotOf[k] = spot;
    }
    const open = new Map();
    mesh.faces.forEach(([first, last], face) => {
        for (let k = first * 3; k < last * 3 + 3; k += 3) {
            for (let n = 0; n < 3; n++) {
                const [a, b] = [spotOf[index[k + n]], spotOf[index[k + ((n + 1) % 3)]]];
                if (a === b) continue;
                const back = b * spots.size + a;
                if (open.has(back)) open.delete(back); else open.set(a * spots.size + b, face);
            }
        }
    });
    const at = new Map();
    for (const [side, face] of open) for (const spot of [side % spots.size, Math.floor(side / spots.size)]) { if (!at.has(spot)) at.set(spot, new Set()); at.get(spot).add(face); }
    const apart = [...at.values()].filter((own) => new Set([...own].map((face) => faces[face].part)).size > 1);
    return [...new Set(apart.flatMap((own) => [...own]))].sort((a, b) => a - b);
}

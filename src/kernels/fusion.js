// Fusion's exact geometry (crates/fusion).

import { exportsOf } from './module.js';

// A Fusion .smbh file (an ACIS SAB file), read and kept in the
// module: its handle, for sabStates and sabBodies, until closeSab.
export function openSab(bytes) {
    const e = exportsOf();
    const at = e.bytes(bytes.length);
    new Uint8Array(e.memory.buffer, at, bytes.length).set(bytes);
    const file = e.sab_open();
    if (file < 0) throw new Error('not an ASM binary file');
    return file;
}

export function closeSab(file) {
    const e = exportsOf();
    e.sab_close(file);
}

// The numbers of the file's history states, in order, or null with
// no history.
export function sabStates(file) {
    const e = exportsOf();
    const count = e.sab_states(file);
    if (count < 0) return null;
    return Array.from(new Float64Array(e.memory.buffer, e.result(), count));
}

// The design's bodies (number null) or the model's after history state
// `number`, as formats/fusion/brep.js's readBrepBodies gives them.
export function sabBodies(file, number) {
    const e = exportsOf();
    const state = number !== null && number !== undefined;
    if (!e.sab_bodies(file, state ? 1 : 0, state ? number : 0)) throw new Error("couldn't read the file's bodies");
    return bodiesFrom(e, state);
}

// sab_bodies' results: for each body 0 (none) or 1, which of the finished
// model's bodies it is, its face count and its arrays' lengths, then each
// face's surface (a kind and eight numbers) and material (where its id
// starts in the text, or -1). The arrays follow one another in `floats`
// (triangles, normals, edges) and `wholes` (face starts, edge starts).
const SURFACE_KINDS = [null, 'plane', 'cylinder', 'cone', 'sphere', 'torus', 'spline'];
function bodiesFrom(e, state) {
    const buffer = e.memory.buffer;
    const r = new Float64Array(buffer, e.result(), e.result_len());
    const floatsAt = e.floats();
    const wholesAt = e.wholes();
    const text = new Uint8Array(buffer, e.text());
    let at = 0;
    let f = 0;
    let w = 0;
    const floats = (n) => { const out = new Float32Array(buffer, floatsAt + 4 * f, n).slice(); f += n; return out; };
    const wholes = (n) => { const out = new Uint32Array(buffer, wholesAt + 4 * w, n).slice(); w += n; return out; };
    const bodies = [];
    const count = r[at++];
    for (let b = 0; b < count; b++) {
        if (!r[at++]) { bodies.push(null); continue; }
        const [finished, faces, triangles, normals, faceStarts, edges, edgeStarts] = r.subarray(at, at + 7);
        at += 7;
        const surfaces = [];
        for (let k = 0; k < faces; k++, at += 9) {
            const kind = SURFACE_KINDS[r[at]];
            const v = (j) => [r[at + j], r[at + j + 1], r[at + j + 2]];
            if (!kind) surfaces.push(null);
            else if (kind === 'plane') surfaces.push({ kind, point: v(1), normal: v(4) });
            else if (kind === 'cylinder') surfaces.push({ kind, point: v(1), axis: v(4), radius: r[at + 7] });
            else if (kind === 'cone') surfaces.push({ kind, point: v(1), axis: v(4), angle: r[at + 7] });
            else if (kind === 'sphere') surfaces.push({ kind, point: v(1), radius: r[at + 7] });
            else if (kind === 'torus') surfaces.push({ kind, point: v(1), axis: v(4), major: r[at + 7], minor: r[at + 8] });
            else surfaces.push({ kind });
        }
        const faceMaterials = [];
        for (let k = 0; k < faces; k++) {
            const from = r[at++];
            // A material's id is 36 characters (a UUID).
            faceMaterials.push(from < 0 ? null : String.fromCharCode(...text.subarray(from, from + 36)));
        }
        const body = {
            surfaces,
            triangles: floats(triangles),
            normals: floats(normals),
            faceStarts: wholes(faceStarts),
            edges: floats(edges),
            edgeStarts: wholes(edgeStarts),
            faces,
            faceMaterials,
        };
        if (state) body.finished = finished;
        bodies.push(body);
    }
    return bodies;
}

// SolidWorks parts' Parasolid history (crates/parasolid).

import { exportsOf, textOf } from './module.js';

// A SolidWorks part's Parasolid history (ps.rs): the partition and
// deltas transmits (deltas may be missing) and the base schema as
// text, a type a line. Its handle, for parasolidBodies until
// closeParasolid, and for each state the lists of values its
// UNICODE_VALUES nodes hold.
export function openParasolid(partition, deltas, schema) {
    const e = exportsOf();
    const text = new TextEncoder().encode(schema);
    const d = deltas || new Uint8Array(0);
    const at = e.bytes(partition.length + d.length + text.length);
    const into = new Uint8Array(e.memory.buffer, at, partition.length + d.length + text.length);
    into.set(partition, 0);
    into.set(d, partition.length);
    into.set(text, partition.length + d.length);
    const file = e.ps_open(partition.length, d.length, text.length);
    if (file < 0) throw new Error(textOf());
    const r = new Float64Array(e.memory.buffer, e.result(), e.result_len());
    let k = 0;
    const states = [];
    for (let s = r[k++]; s > 0; s--) {
        const lists = [];
        for (let n = r[k++]; n > 0; n--) {
            const length = r[k++];
            lists.push(Array.from(r.subarray(k, k + length)));
            k += length;
        }
        states.push(lists);
    }
    return { file, states };
}

export function closeParasolid(file) {
    const e = exportsOf();
    e.ps_close(file);
}

// One state's bodies, meshed: { body, triangles, normals, faceStarts, faceIds, approximate }.
export function parasolidBodies(file, state) {
    const e = exportsOf();
    const count = e.ps_bodies(file, state);
    if (count < 0) throw new Error(textOf());
    const buffer = e.memory.buffer;
    const r = new Float64Array(buffer, e.result(), e.result_len());
    const floatsAt = e.floats();
    const wholesAt = e.wholes();
    let k = 0;
    let f = 0;
    let w = 0;
    const out = [];
    for (let b = 0; b < count; b++) {
        const [body, triangles, normals, starts, approximate, faces] = r.subarray(k, k + 6);
        k += 6;
        const faceIds = Array.from(r.subarray(k, k + faces));
        k += faces;
        const t = new Float32Array(buffer, floatsAt + 4 * f, triangles).slice();
        f += triangles;
        const n = new Float32Array(buffer, floatsAt + 4 * f, normals).slice();
        f += normals;
        const faceStarts = new Uint32Array(buffer, wholesAt + 4 * w, starts).slice();
        w += starts;
        out.push({ body, triangles: t, normals: n, faceStarts, faceIds, approximate });
    }
    return out;
}

// The exact shape of one of a state's bodies, the `k`-th of those
// parasolidBodies gives, as numbers (crates/parasolid/src/shape.rs says which;
// export/kernel-shape.js reads them), or null.
export function parasolidShape(file, state, k) {
    const e = exportsOf();
    const found = e.ps_shape(file, state, k);
    if (found < 0) throw new Error(textOf());
    return found ? new Float64Array(e.memory.buffer, e.result(), e.result_len()).slice() : null;
}

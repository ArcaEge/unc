// Designs and bodies from plain triangles, for the formats that hold only
// those: STL, 3MF, OBJ, PLY, glTF and STEP's finished shapes.

import { meshBody as meshSoup } from '../kernels/shared.js';

// A design with one component and no history.
export const design = (bodies) => ({
    name: null, rootName: null, references: [],
    components: [{ name: null, bodies, sketches: [], hidden: [] }],
    timeline: [], hiddenBodies: [], upAxis: 'z',
});

// Exchange formats don't name the design, so it takes the file's name.
export const named = (design, fileName) => ({ ...design, name: (fileName || '').replace(/(\.gcode)?\.[^.]+$/i, '') || null });

// Meshes another reader has already turned into triangles (glTF, through
// three.js's own loader), as a design: each { name, positions, colours }.
export function meshDesign(meshes, upAxis = 'z') {
    const bodies = meshes.filter((m) => m.positions.length >= 9).map((m, k) => meshBody(m.positions, m.name || `Mesh ${k + 1}`, m.colours));
    if (!bodies.length) throw new Error('it has no faces');
    return { ...design(bodies), upAxis };
}

// A body from a bare triangle soup (centimetres, 9 numbers a triangle), as
// an STL, 3MF or OBJ gives it: flat regions as its faces and sharp sides as
// its edges. `colours`, where given, is an RGB per triangle.
//
// An STL has no faces, so flat regions are found by joining neighbouring
// triangles that lie in one plane; that is what measuring picks as a face.
// Edges are where neighbours meet at a sharp angle, or where the mesh is
// open, chained so each one measures as one line or curve. The WebAssembly
// module works them out (crates/geometry/src/bodies.rs); past 400,000
// triangles the mesh is drawn as one face with no edges.
export function meshBody(raw, name, colours = null) {
    const count = raw.length / 9;
    const { order, ...shape } = meshSoup(raw);
    const body = { name, ...shape };
    if (!colours) return body;
    const first = colours.subarray(0, 3).join();
    let mixed = false;
    for (let t = 1; t < count && !mixed; t++) mixed = colours.subarray(t * 3, t * 3 + 3).join() !== first;
    if (!mixed) { body.color = Array.from(colours.subarray(0, 3)); return body; }
    body.colors = new Float32Array(count * 9);
    order.forEach((t, k) => { for (let c = 0; c < 3; c++) body.colors.set(colours.subarray(t * 3, t * 3 + 3), k * 9 + c * 3); });
    return body;
}

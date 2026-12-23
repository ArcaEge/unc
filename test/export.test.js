// Writing bodies to STEP, 3MF and STL, and opening them again.

import assert from 'node:assert/strict';
import test from 'node:test';
import { createUnc } from '../src/index.js';
import { giveExact } from '../src/core/exact.js';
import { mended } from '../src/export/facets.js';
import { stlBox, threemfBox } from './files.js';
import { mesher } from './occt.js';

const unc = createUnc({ mesher });
const near = (a, b, within) => assert.ok(Math.abs(a - b) <= within, `${a} is not ${b}`);
const again = async ({ blob, extension }) => unc.open(blob, { name: `again.${extension}` });
const all = (design) => design.components.flatMap(({ bodies }) => bodies);
const partsOf = (design) => design.components.filter(({ bodies }) => bodies.length).map(({ name, bodies }) => ({ name, bodies }));

// A cylinder of radius 1 and height 2 cm, as fusion-shape.js would give it.
const circle = (z) => ({ kind: 'ellipse', centre: [0, 0, z], major: [1, 0, 0], minor: [0, 1, 0] });
const cylinder = () => ({
    vertices: [[1, 0, 0], [1, 0, 2]],
    edges: [{ a: 0, b: 0, from: 0, to: 2 * Math.PI, curve: circle(0) }, { a: 1, b: 1, from: 0, to: 2 * Math.PI, curve: circle(2) }],
    shells: [{ lump: 0, faces: [
        { reversed: false, surface: { kind: 'plane', point: [0, 0, 0], normal: [0, 0, -1] }, loops: [[{ edge: 0, backwards: true }]] },
        { reversed: false, surface: { kind: 'plane', point: [0, 0, 2], normal: [0, 0, 1] }, loops: [[{ edge: 1, backwards: false }]] },
        { reversed: false, surface: { kind: 'cone', centre: [0, 0, 0], axis: [0, 0, 1], major: [1, 0, 0], sine: 0, cosine: 1, ratio: 1 },
            loops: [[{ edge: 0, backwards: false }], [{ edge: 1, backwards: true }]] },
    ] }],
});
// Its triangles, coarse: eight sides.
function drum() {
    const out = [];
    const at = (k, z) => [Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4), z];
    for (let k = 0; k < 8; k++) {
        out.push([0, 0, 0], at(k + 1, 0), at(k, 0), [0, 0, 2], at(k, 2), at(k + 1, 2));
        out.push(at(k, 0), at(k + 1, 0), at(k + 1, 2), at(k, 0), at(k + 1, 2), at(k, 2));
    }
    return Float32Array.from(out.flat());
}

test('writes a mesh as a solid of flat faces', async () => {
    const design = await unc.open(new Blob([stlBox([10, 20, 30])]), { name: 'box.stl' });
    const made = await design.export(partsOf(design), 'step');
    assert.deepEqual(made.flat, all(design));
    const text = await made.blob.text();
    assert.equal(text.match(/ADVANCED_FACE\(/g).length, 6);
    assert.equal(text.match(/MANIFOLD_SOLID_BREP\(/g).length, 1);
    const back = await again(made);
    const { volume, closed } = back.properties(all(back));
    assert.ok(closed);
    near(volume, 6, 1e-6);
});

test('writes a known shape with its true surfaces', async () => {
    const design = await unc.open(new Blob([stlBox([1, 1, 1])]), { name: 'box.stl' });
    const body = giveExact({ name: "Dowel 'ø'", color: [1, 0, 0], triangles: drum() }, async () => cylinder());
    const made = await design.export([{ name: 'Pins', bodies: [body] }, { name: 'Box', bodies: all(design) }], 'step', { name: 'Two parts' });
    assert.deepEqual(made.flat, all(design));
    const text = await made.blob.text();
    assert.equal(text.match(/CYLINDRICAL_SURFACE\(/g).length, 1);
    assert.equal(text.match(/NEXT_ASSEMBLY_USAGE_OCCURRENCE\(/g).length, 2);
    const back = await again(made);
    const pin = all(back).find(({ color }) => color?.[0] > 0.9 && color[1] < 0.1);
    // Closer to a cylinder than the eight sides it was drawn with (5.66).
    near(back.properties([pin]).volume, 2 * Math.PI, 0.12);
});

test('makes one that can\'t be written as it is of flat faces', async () => {
    const design = await unc.open(new Blob([stlBox([1, 1, 1])]), { name: 'box.stl' });
    const broken = cylinder();
    broken.edges[0].curve = null;
    for (const read of [async () => broken, async () => null, async () => { throw new Error('no'); }]) {
        const body = giveExact({ name: 'Dowel', triangles: drum() }, read);
        const made = await design.export([{ name: 'Pins', bodies: [body] }], 'step');
        assert.deepEqual(made.flat, [body]);
        assert.equal((await made.blob.text()).match(/ADVANCED_FACE\(/g).length, 10);
    }
});

test('writes 3MF with names and colours, and STL', async () => {
    const design = await unc.open(new Blob([threemfBox([10, 20, 30])]), { name: 'box.3mf' });
    const [box] = all(design);
    const colors = new Float32Array(box.triangles.length).map((_, k) => (k < 9 ? [0, 0, 1][k % 3] : [0, 1, 0][k % 3]));
    const parts = [{ name: 'Lid & <co>', bodies: [{ ...box, name: 'A "lid"', color: [0, 1, 0], colors }, { ...box, name: 'Pin', color: [1, 0, 0] }] }];
    const three = await again(await design.export(parts, '3mf'));
    assert.deepEqual(all(three).map(({ name }) => name), ['A "lid"', 'Pin']);
    assert.ok(all(three)[0].colors);
    assert.deepEqual(Array.from(all(three)[1].color).map((v) => v.toFixed(2)), ['1.00', '0.00', '0.00']);
    near(three.properties([all(three)[1]]).volume, 6, 1e-4);
    const stl = await design.export(parts, 'stl');
    assert.equal(stl.blob.size, 84 + 24 * 50);
    near((await again(stl)).properties(all(await again(stl))).volume, 12, 1e-3);
});

test('closes hair gaps between faces, and leaves real openings', () => {
    // How many sides have no side the other way.
    const open = (triangles) => {
        const { points, corners } = mended(triangles);
        const sides = new Map();
        for (let k = 0; k < corners.length; k++) {
            const [a, b] = [corners[k], corners[k % 3 === 2 ? k - 2 : k + 1]];
            const [key, way] = a < b ? [a * points.length + b, 1] : [b * points.length + a, -1];
            sides.set(key, (sides.get(key) || 0) + way);
        }
        return [...sides.values()].reduce((sum, n) => sum + Math.abs(n), 0);
    };
    const whole = drum();
    assert.equal(open(whole), 0);
    // One side of the wall cut in two, its middle a hair off the straight.
    const at = whole.length - 18;
    const [a, b, c, d] = [whole.slice(at, at + 3), whole.slice(at + 3, at + 6), whole.slice(at + 6, at + 9), whole.slice(at + 15, at + 18)];
    const middle = [(a[0] + b[0]) / 2 + 0.002, (a[1] + b[1]) / 2, 0];
    assert.equal(open(Float32Array.from([...whole.slice(0, at), ...a, ...middle, ...d, ...middle, ...b, ...c, ...middle, ...c, ...d])), 0);
    // Without its last triangle, three are.
    assert.equal(open(whole.slice(0, -9)), 3);
});

test('stops when it is called off, and says when there is nothing', async () => {
    const design = await unc.open(new Blob([stlBox([1, 1, 1])]), { name: 'box.stl' });
    await assert.rejects(design.export(partsOf(design), 'step', { signal: AbortSignal.abort() }), { name: 'AbortError' });
    await assert.rejects(design.export([], 'stl'), /nothing to write/);
    const heard = [];
    await design.export(partsOf(design), 'stl', { onProgress: (event) => heard.push(event) });
    assert.deepEqual(heard, [{ done: 0, total: 1 }]);
});

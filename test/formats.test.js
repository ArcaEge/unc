// Each format reads a file made up for it, and gives the same box.

import assert from 'node:assert/strict';
import test from 'node:test';
import { createUnc } from '../src/index.js';
import { dxfCircle, gcodeSquare, glbBox, objBox, plyBox, stepBox, stlBox, threemfBox } from './files.js';
import { mesher } from './occt.js';

const unc = createUnc({ mesher });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-4, `${a} should be ${b}`);

// 10 by 20 by 30 mm, so 1 by 2 by 3 cm.
const MM = [10, 20, 30];
const boxes = { 'box.stl': stlBox(MM), 'box.obj': objBox(MM), 'box.ply': plyBox(MM), 'box.3mf': threemfBox(MM), 'box.step': stepBox(MM), 'box.glb': glbBox([0.01, 0.02, 0.03]) };
for (const [name, bytes] of Object.entries(boxes)) {
    test(`${name} is a closed box`, async () => {
        const design = await unc.open(bytes, { name });
        assert.equal(design.kind, 'design');
        const bodies = design.components.flatMap((component) => component.bodies);
        assert.equal(bodies.length, 1);
        assert.equal(bodies[0].faceStarts.length, 6);
        const { volume, area, closed, size } = design.properties(bodies);
        near(volume, 6);
        near(area, 22);
        assert.equal(closed, true);
        size.forEach((length, k) => near(length, k + 1));
    });
}

test('a DXF is its outlines, by layer', async () => {
    const design = await unc.open(dxfCircle(10), { name: 'plate.dxf' });
    const [sketch] = design.components[0].sketches;
    assert.equal(sketch.name, 'Cut');
    assert.ok(sketch.lines.length >= 6 * 12);
});

test('G-code is the path the nozzle prints', async () => {
    const design = await unc.open(gcodeSquare(), { name: 'print.gcode' });
    const lines = design.components.flatMap((component) => component.sketches).reduce((sum, sketch) => sum + sketch.lines.length / 6, 0);
    assert.equal(lines, 4);
});

test('a file that says nothing useful gives a readable reason', async () => {
    const quiet = console.error;
    console.error = () => {};
    try {
        for (const name of ['a.f3d', 'a.fcstd', 'a.sldprt', 'a.step', 'a.stl', 'a.3mf', 'a.obj', 'a.ply', 'a.dxf']) {
            await assert.rejects(unc.open(new Uint8Array(300).fill(7), { name }), (error) => {
                assert.match(error.message, /^[a-z]/, `${name}: ${error.message}`);
                return true;
            });
            await assert.rejects(unc.open(new Uint8Array(0), { name }), { message: 'the file is empty' });
        }
    } finally {
        console.error = quiet;
    }
});

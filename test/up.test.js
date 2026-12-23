// Which way up a design stands.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUnc } from '../src/index.js';
import { readUpAxis } from '../src/formats/fusion/names.js';
import { stepBox } from './files.js';
import { mesher } from './occt.js';

// A named view as Fusion saves it: the camera, `gap` bytes that depend on the
// version, and the name.
function view(name, { eye = [0, 0, 0], target = [0, 0, 0], up }, gap = 16) {
    const bytes = Buffer.alloc(84 + gap + 4 + name.length * 2);
    Buffer.from('0c26f7f84144d93f', 'hex').copy(bytes);
    [[8, eye], [36, target], [60, up]].forEach(([at, vector]) => vector.forEach((value, k) => bytes.writeDoubleLE(value, at + k * 8)));
    bytes.writeUInt32LE(name.length, 84 + gap);
    bytes.write(name, 88 + gap, 'utf16le');
    return bytes;
}
const design = (names, top, front, gap) => new Uint8Array(Buffer.concat([
    Buffer.alloc(50, 7), view(names[0], top, gap), Buffer.alloc(60), view(names[1], front, gap), Buffer.alloc(60), view(names[2], front, gap), Buffer.alloc(50),
]));
const Z_UP = [{ target: [0, 0, -1], up: [0, 1, 0] }, { target: [0, 1, 0], up: [0, 0, 1] }];
const Y_UP = [{ target: [0, -1, 0], up: [0, 0, -1] }, { target: [0, 0, -1], up: [0, 1, 0] }];

test('a Fusion design stands as its saved views do', () => {
    assert.equal(readUpAxis(design(['TOP', 'FRONT', 'RIGHT'], ...Z_UP)), 'z');
    assert.equal(readUpAxis(design(['TOP', 'FRONT', 'RIGHT'], ...Y_UP)), 'y');
});

test('the views are found in any language and version', () => {
    assert.equal(readUpAxis(design(['OBEN', 'VORNE', 'RECHTS'], ...Y_UP)), 'y');
    assert.equal(readUpAxis(design(['TOP', 'FRONT', 'RIGHT'], ...Y_UP, 90)), 'y');
});

test('a view cube turned over puts the other end up', () => {
    const [top, front] = [{ eye: [1, 2, -20], target: [1, 2, 3], up: [0, -1, 0] }, { eye: [1, 30, 3], target: [1, 2, 3], up: [0, 0, -1] }];
    assert.equal(readUpAxis(design(['TOP', 'FRONT', 'RIGHT'], top, front)), '-z');
});

test('a design with no views to go by says nothing', () => {
    assert.equal(readUpAxis(new Uint8Array(500)), null);
    assert.equal(readUpAxis(design(['TOP', 'FRONT', 'RIGHT'], Z_UP[0], Y_UP[1])), null);
    assert.equal(readUpAxis(design(['TOP', 'FRONT', 'RIGHT'], ...Z_UP).subarray(0, 200)), null);
});

const upOf = async (size, program) => {
    const file = Buffer.from(stepBox(size)).toString('latin1').replace(/FILE_NAME\s*\([\s\S]*?\);/, `FILE_NAME('a','2026-01-01T00:00:00',(''),(''),'','${program}','');`);
    assert.ok(file.includes(program));
    return (await createUnc({ mesher }).open(Buffer.from(file, 'latin1'), { name: 'a.step' })).upAxis;
};

test('a STEP file from a program that works Y up lies on its flat side', async () => {
    assert.equal(await upOf([50, 20, 40], 'SolidWorks 2024'), 'y');
    assert.equal(await upOf([50, 40, 20], 'SolidWorks 2024'), 'z');
});

test('any other STEP file is Z up unless it is a slab on its edge', async () => {
    assert.equal(await upOf([50, 20, 40], 'Autodesk Translation Framework v14'), 'z');
    assert.equal(await upOf([50, 2, 40], 'Autodesk Translation Framework v14'), 'y');
    assert.equal(await upOf([50, 40, 2], 'Autodesk Translation Framework v14'), 'z');
});

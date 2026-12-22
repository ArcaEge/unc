import assert from 'node:assert/strict';
import { it } from 'node:test';
import { paintBodies, readAppearances, readAssetNames, unblocked } from '../src/formats/fusion/appearances.js';

const GLASS = '00000000-0000-0000-0000-00000000000A';
const PAINT = '00000000-0000-0000-0000-00000000000B';

// A Generic record: its name and id, then its colour, its light filter and
// how see-through it is, where Fusion puts them.
function record(id, rgb, clear, cloud = clear > 0) {
    const head = new TextEncoder().encode(`GenericSchema....${id}`);
    const bytes = new Uint8Array(head.length + 400);
    bytes.set(head);
    const view = new DataView(bytes.buffer);
    const put = (at, value) => view.setFloat64(head.length + at, value, true);
    put(60, 1);
    rgb.forEach((value, k) => put(69 + k * 8, value));
    put(93, cloud ? 0 : 1);
    for (let k = 0; k < 4; k++) put(193 + k * 8, 1);
    put(238, clear);
    return bytes;
}
// Records in Fusion's linked blocks of 128 bytes.
function blocks(...records) {
    const parts = records.flatMap((bytes) => Array.from({ length: Math.ceil(bytes.length / 128) }, (_, k) => ({ bytes: bytes.subarray(k * 128, k * 128 + 128), first: k === 0, last: (k + 1) * 128 >= bytes.length })));
    const out = new Uint8Array(16 + parts.length * 136);
    const view = new DataView(out.buffer);
    view.setUint32(0, 136, true);
    parts.forEach(({ bytes, first, last }, k) => {
        view.setInt32(16 + k * 136, last ? -1 : k + 1, true);
        view.setUint32(20 + k * 136, bytes.length | (first ? 0x10000 : 0), true);
        out.set(bytes, 24 + k * 136);
    });
    return out;
}
const empty = () => ({ colours: new Map(), material: null, looks: new Map(), lookNames: new Map(), materialLook: null, physical: new Set(), densities: new Set(), classes: new Set() });
const read = (...records) => {
    const into = empty();
    readAppearances(blocks(...records), into);
    return into;
};
const body = (appearance, faces = [null, null]) => ({ appearance, faceAppearances: faces, faceStarts: [0, 1], triangles: new Float32Array(18) });

it('paints glass see-through and in its own colour, and nothing else', () => {
    const appearances = read(record(PAINT, [0.5, 0.25, 0.125], 0), record(GLASS, [0.4, 0.7, 0.8], 1));
    const bodies = [body(GLASS), body(PAINT), body(null), body(GLASS, [PAINT, null]), body(PAINT, [GLASS, GLASS])];
    paintBodies([{ bodies }], appearances);
    assert.deepEqual(bodies[0].color, [0.4, 0.7, 0.8]);
    assert.ok(Math.abs(bodies[0].opacity - 0.3) < 1e-12);
    assert.deepEqual(bodies[1].color, [0.5, 0.25, 0.125]);
    assert.deepEqual(bodies.slice(1, 4).map((one) => one.opacity), [undefined, undefined, undefined]);
    assert.ok(Math.abs(bodies[4].opacity - 0.3) < 1e-12);
});
it('reads the colour of an opaque one from the cloud library', () => {
    const bodies = [body(PAINT)];
    paintBodies([{ bodies }], read(record(PAINT, [0.25, 0.5, 0.25], 0, true)));
    assert.deepEqual([bodies[0].color, bodies[0].opacity], [[0.25, 0.5, 0.25], undefined]);
});
it('goes by how see-through it is', () => {
    const bodies = [body(GLASS)];
    paintBodies([{ bodies }], read(record(GLASS, [1, 1, 1], 0.5)));
    assert.ok(Math.abs(bodies[0].opacity - 0.65) < 1e-12);
});
it('joins the blocks a record is kept in', () => {
    const [long, short] = [record(GLASS, [0.4, 0.7, 0.8], 1), new Uint8Array([1, 2, 3])];
    assert.deepEqual(unblocked(blocks(long, short)), new Uint8Array([...long, ...short]));
    for (const other of [long, short, new Uint8Array(0)]) assert.equal(unblocked(other), other);
    const loop = blocks(long);
    new DataView(loop.buffer).setInt32(16 + 136, 0, true);
    assert.ok(unblocked(loop).length <= long.length);
});
it('names an appearance from either library', () => {
    const text = (value) => [...new Uint8Array(Uint32Array.of(value.length).buffer), ...new TextEncoder().encode(value)];
    const entry = (schema, ...parts) => new Uint8Array([...new TextEncoder().encode(`${schema}\0`), ...parts.flat()]);
    const one = [1, 0, 0, 0];
    const into = empty();
    readAssetNames(blocks(
        entry('PrismMetalSchema', text('Prism-1'), text('Prism-1'), one, text('Metal'), text('Tin - dull')),
        entry('PrismTransparentSchema', text('A glass with a name long enough to run into the next block'), text('PrismTransparentSchema'), one, text('Glass'), text('Glass'), one, text('Glass'), one, text('cloud/thumbnail/1/Prism-2.jpg')),
    ), into);
    assert.deepEqual([...into.lookNames], [['Prism-1', 'Tin - dull'], ['Prism-2', 'A glass with a name long enough to run into the next block']]);
});

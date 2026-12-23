import assert from 'node:assert/strict';
import { it } from 'node:test';
import { lookIdAt } from '../src/formats/fusion/bytes.js';
import { paintBodies, readAppearances, readAssetNames, unblocked } from '../src/formats/fusion/appearances.js';
import { readScene } from '../src/formats/fusion/scene.js';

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

const ascii = (value) => [...new Uint8Array(Uint32Array.of(value.length).buffer), ...new TextEncoder().encode(value)];
const doubles = (...values) => [...new Uint8Array(Float64Array.from(values).buffer)];
// A current record, its colour where its kind puts it: 0 opaque, 2 layered.
const prism = (id, rgb, { kind = 0, alpha = 1 } = {}) => new Uint8Array([
    ...new TextEncoder().encode(`Prism${kind ? 'Layered' : 'Opaque'}Schema`), ...ascii(id), ...ascii('Prism-1'), ...ascii('schema'),
    0, 0, 0, 0, kind, 0, 0, 0, ...new Array(kind === 2 ? 13 : 0).fill(0), ...doubles(...rgb, alpha), 0, 0, ...doubles(0.02), ...doubles(1, 1, 1, 1), ...new Array(40).fill(0),
]);
const colourOf = (...records) => read(...records).colours.get(PAINT)?.rgb;

it('reads black, white and full blue as they are', () => {
    for (const rgb of [[0, 0, 0], [1, 1, 1], [0, 0.5, 1], [0, 0, 1], [0.25, 0, 0]]) {
        assert.deepEqual(colourOf(prism(PAINT, rgb)), rgb);
        assert.deepEqual(colourOf(prism(PAINT, rgb, { kind: 2 })), rgb);
        assert.deepEqual(colourOf(prism(PAINT, rgb, { alpha: 0 })), rgb);
        assert.deepEqual(colourOf(record(PAINT, rgb, 0)), rgb);
    }
});
it('reads white glass, though its light filter is white too', () => {
    assert.deepEqual(read(prism(GLASS, [0.5, 0.5, 0.5]), record(GLASS, [1, 1, 1], 0.5)).colours.get(GLASS), { rgb: [1, 1, 1], clear: 0.5, prism: true });
});
it('finds the colour of one that was converted many times', () => {
    assert.deepEqual(colourOf(prism(PAINT + '_Post2015'.repeat(200), [0.5, 0.125, 0.75])), [0.5, 0.125, 0.75]);
});
it('knows a colour that is only a picture in the library, and leaves the rest white', () => {
    const LINK = 'CCCCCCCC-1111-4222-8333-444444444444';
    const bitmap = (file) => new Uint8Array([...new TextEncoder().encode('UnifiedBitmapSchema'), ...ascii(LINK), ...ascii('schema'), 0, 0, 0, 0, ...ascii(file), ...new Array(40).fill(0)]);
    const metal = new Uint8Array([
        ...new TextEncoder().encode('PrismMetalSchema'), ...ascii(PAINT), ...ascii('Prism-1'), ...ascii('schema'),
        0, 0, 0, 0, 1, 0, 0, 0, ...doubles(1, 1, 1, 1), 0, 1, 1, 1, 0, 0, ...ascii(LINK), ...new Array(80).fill(0),
    ]);
    const [red, green, blue] = colourOf(metal, bitmap('copper_raw_color.jpg'));
    assert.ok(red > green && green > blue);
    assert.deepEqual(colourOf(metal, bitmap('another_color.jpg')), [1, 1, 1]);
    assert.deepEqual(colourOf(metal), [1, 1, 1]);
});
it('gives a body with no appearance the look of its own material', () => {
    const bodies = [{ ...body(null), material: PAINT }, { ...body(GLASS), material: PAINT }, body(null)];
    paintBodies([{ bodies }], { ...read(prism(PAINT, [0, 0, 0]), prism(GLASS, [1, 1, 1])), material: [0.5, 0.5, 0.5] });
    assert.deepEqual(bodies.map((one) => one.color), [[0, 0, 0], [1, 1, 1], [0.5, 0.5, 0.5]]);
    assert.ok(bodies.every((one) => !('material' in one)));
});

// A string as the scene and the design write one.
const wide = (value) => [...new Uint8Array(Uint32Array.of(value.length).buffer), ...new Uint8Array(Uint16Array.from(value, (c) => c.charCodeAt(0)).buffer)];
it('reads an id however long it is, and nothing like one', () => {
    const at = (value) => {
        const bytes = new Uint8Array([...wide(value), 0, 0]);
        return lookIdAt(bytes, new DataView(bytes.buffer), 0);
    };
    assert.deepEqual(at(PAINT), { id: PAINT, end: 76 });
    assert.deepEqual(at(PAINT + '_Post2015'.repeat(175)), { id: PAINT, end: 76 + 175 * 18 });
    for (const other of ['', 'Body', `${PAINT}_Post201`, `${PAINT}_Post2016`, PAINT.replaceAll('0', 'x'), PAINT.toLowerCase()]) assert.equal(at(other), null);
});
it('finds which appearance and which material each body has', () => {
    const ints = (...values) => [...new Uint8Array(Uint32Array.from(values).buffer)];
    // A triangle, its format written out the first time.
    const mesh = (first) => [...wide('OgsSimpleMesh'), ...new Array(24).fill(0), ...ints(4), 0, 0, 0, ...wide('VertexFormat'), ...wide('F1'),
        ...(first ? [...ints(1), ...ints(2, 0, 0, 0, 0, 0)] : []), ...ints(0, 0, 0, 36), 0, 0];
    const attribute = (label, id) => [...wide(label), 2, 0, 0, 0, 1, ...wide(id), 0, 0, 0, 0];
    const one = (first, material, face, own) => [
        ...attribute('FPrioritizedProteinAttribute', material), ...(face ? attribute('FProteinEffectAttribute', face) : []),
        ...wide('Face'), 0, 0, ...mesh(first), ...(own ? attribute('FProteinEffectAttribute', own) : []), ...wide('Body'), 0, 0,
    ];
    const long = '_Post2015'.repeat(120);
    const world = new Uint8Array([...one(true, PAINT + long), ...one(false, PAINT, null, GLASS + long), ...one(false, '', GLASS), ...new Array(16).fill(0)]);
    const [{ bodies }] = readScene(world, new Uint8Array(Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0).buffer));
    assert.deepEqual(bodies.map((found) => [found.material, found.appearance, found.faceAppearances]), [[PAINT, null, [null]], [PAINT, GLASS, [null]], [null, null, [GLASS]]]);
});

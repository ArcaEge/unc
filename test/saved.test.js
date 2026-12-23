import assert from 'node:assert/strict';
import { test } from 'node:test';
import { packed, savedModels, unpacked } from '../src/core/saved.js';

// The storage, in memory. Like a disk, it gives back copies.
function memoryStore({ quota = Infinity } = {}) {
    const about = new Map();
    const models = new Map();
    return {
        about,
        list: async () => structuredClone([...about.values()]),
        get: async (key) => models.get(key) && { tree: structuredClone(models.get(key).tree), data: models.get(key).data },
        async put(entry, model) {
            const total = [...about.values()].reduce((sum, { size }) => sum + size, entry.size);
            if (total > quota) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
            about.set(entry.key, entry);
            models.set(entry.key, { tree: structuredClone(model.tree), data: model.data });
        },
        touch: async (entry) => { about.set(entry.key, entry); },
        remove: async (keys) => { for (const key of keys) { about.delete(key); models.delete(key); } },
    };
}

const mesh = (size) => ({
    name: 'Plate', color: [1, 0, 0], faces: [[0, 1]], faceColors: [null], normal: null,
    position: Float32Array.from({ length: size }, (_, k) => k / 7), index: Uint32Array.of(0, 1, 2),
});
const made = (size = 9) => {
    const node = { name: 'Lid', meshes: [], children: [] };
    return Object.assign([mesh(size)], { root: { name: 'Top', meshes: [0], children: [node] }, missing: [{ node, name: 'Lost' }] });
};
const file = (seed) => new Uint8Array(200_000).fill(seed);
const setUp = (options = {}) => {
    let clock = 0;
    const store = memoryStore(options);
    const make = (version = '1') => savedModels({ store, slow: 0, version, now: () => ++clock, ...options });
    return { store, make, saved: make() };
};
const never = () => assert.fail('it is made again');

test('a model comes back as it was made, without being made again', async () => {
    const { saved } = setUp();
    const first = await saved(file(1), 'step', async () => made());
    await saved.settled();
    const again = await saved(file(1), 'step', never);
    assert.deepEqual([...again], [...first]);
    assert.deepEqual(again.root, first.root);
    // What is missing still points into the tree.
    assert.equal(again.missing[0].node, again.root.children[0]);
});

test('other contents, another way of making it and another version are made anew', async () => {
    const { saved, make, store } = setUp();
    await saved(file(1), 'step', async () => made());
    await saved.settled();
    let count = 0;
    const counted = async () => { count++; return made(); };
    await saved(file(2), 'step', counted);
    await saved(file(1), 'iges', counted);
    await saved.settled();
    assert.equal(store.about.size, 3);
    const newer = make('2');
    await newer(file(1), 'step', counted);
    await newer.settled();
    assert.equal(count, 3);
    assert.deepEqual([...store.about.values()].map(({ version }) => version), ['2'], 'what the older version made is gone');
});

test('what was used longest ago goes when the limit is reached', async () => {
    // Each is 4,008 bytes with its three corners' numbers.
    const { saved, store } = setUp({ limit: 13_000 });
    for (const seed of [1, 2, 3]) { await saved(file(seed), 'step', async () => made(1000)); await saved.settled(); }
    await saved(file(1), 'step', never);
    await saved(file(4), 'step', async () => made(1000));
    await saved.settled();
    assert.equal(store.about.size, 3);
    assert.ok([...store.about.values()].reduce((sum, { size }) => sum + size, 0) <= 13_000);
    await saved(file(1), 'step', never);
    await saved(file(3), 'step', never);
    let again = false;
    await saved(file(2), 'step', async () => { again = true; return made(); });
    assert.ok(again);
});

test('one that would take more than half the room isn\'t kept', async () => {
    const { saved, store } = setUp({ limit: 5000 });
    await saved(file(1), 'step', async () => made(1000));
    await saved.settled();
    assert.equal(store.about.size, 0);
});

test('a browser that allows less than the limit makes room once', async () => {
    const { saved, store } = setUp({ quota: 5000 });
    for (const seed of [1, 2]) { await saved(file(seed), 'step', async () => made(1000)); await saved.settled(); }
    assert.equal(store.about.size, 1);
    await saved(file(2), 'step', never);
});

test('quick ones, small files and failures aren\'t kept', async () => {
    const { store } = setUp();
    const saved = savedModels({ store });
    await saved(file(1), 'step', async () => made());
    const eager = savedModels({ store, slow: 0 });
    await eager(new Uint8Array(10), 'step', async () => made());
    assert.equal(await eager(file(2), 'step', async () => null), null);
    await assert.rejects(eager(file(3), 'step', async () => { throw new Error('no'); }), /no/);
    await eager.settled();
    assert.equal(store.about.size, 0);
});

test('without storage files open as they would', async () => {
    const refuse = async () => { throw new Error('refused'); };
    const saved = savedModels({ slow: 0, store: { list: refuse, get: refuse, put: refuse, touch: refuse, remove: refuse } });
    assert.equal((await saved(file(1), 'step', async () => made())).length, 1);
    await saved.settled();
    // The real one, where there is no IndexedDB, as in Node.
    const real = savedModels({ slow: 0 });
    assert.equal((await real(file(1), 'step', async () => made())).length, 1);
    await real.settled();
});

test('numbers of every kind keep their place', () => {
    const meshes = [{ a: Float32Array.of(1.5), b: Float64Array.of(0.1), c: Uint32Array.of(7, 8, 9), d: null, e: 'x' }];
    const { tree, parts, size } = packed({ meshes });
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const part of parts) { bytes.set(new Uint8Array(part.buffer, part.byteOffset, part.byteLength), at); at += part.byteLength; }
    assert.equal(at, size);
    assert.deepEqual(unpacked(tree, bytes.buffer).meshes, meshes);
});

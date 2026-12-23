// What rolling a design back keeps, and what it lets go of.

import assert from 'node:assert/strict';
import test from 'node:test';
import { mostMemory, printOf, room } from '../src/core/kept.js';
import { newestOnly } from '../src/core/worker-client.js';

const MB = 2 ** 20;
// A made-up body of `size` MB, told apart by `n`.
const body = (n, size = 1) => {
    const triangles = new Float32Array(size * MB / 4);
    triangles[7] = n;
    return { triangles, normals: null, edges: null, faceStarts: Uint32Array.from([]) };
};
// Room for `size` MB besides what the page and one step's bodies are taken for.
const roomFor = (size, step = 1) => room((256 + 3 * step + size) * MB);

test('a body that a step leaves as it was is kept once', () => {
    const kept = roomFor(100);
    const shelf = kept.shelf();
    for (let k = 0; k < 50; k++) shelf.set(k, [body(1), null, body(100 + (k >> 3))]);
    assert.equal(kept.used().kept, 8 * MB);
    assert.equal(shelf.get(0)[0].triangles, shelf.get(49)[0].triangles);
    assert.equal(shelf.get(0)[1], null);
    assert.notEqual(shelf.get(0)[2].triangles, shelf.get(49)[2].triangles);
});

test('bodies that differ in one bit, or only in their edges, are told apart', () => {
    const a = body(1);
    const b = body(1);
    assert.equal(printOf(a), printOf(b));
    b.triangles[b.triangles.length - 1] = -0;
    assert.notEqual(printOf(a), printOf(b));
    assert.notEqual(printOf(a), printOf({ ...a, edges: new Float32Array(6) }));
    // Two signs changed, which a plain mix loses.
    const c = body(1);
    c.triangles[20] = -0;
    c.triangles[21] = -0;
    assert.notEqual(printOf(a), printOf(c));
    // The same numbers, in another array.
    assert.notEqual(printOf({ triangles: a.triangles, normals: null }), printOf({ triangles: null, normals: a.triangles }));
});

test('past the limit the steps furthest away go first, the ones behind sooner', () => {
    const kept = roomFor(10);
    const shelf = kept.shelf();
    const left = () => Array.from({ length: 40 }, (_, k) => k).filter((k) => shelf.has(k));
    for (let k = 0; k < 20; k++) {
        shelf.set(k, [body(k)]);
        assert.ok(kept.used().kept <= 10 * MB);
        assert.ok(shelf.has(k));
    }
    assert.deepEqual(left(), [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    // Gone back: what is ahead stays longer than what is behind.
    shelf.get(14);
    shelf.set(13, [body(13)]);
    shelf.set(9, [body(9)]);
    assert.deepEqual(left(), [9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
});

test('what the workers take leaves less room, but never none for the step being shown', () => {
    const kept = roomFor(10);
    const shelf = kept.shelf();
    for (let k = 0; k < 10; k++) shelf.set(k, [body(k)]);
    kept.worker('reader', 6 * MB);
    shelf.set(10, [body(10)]);
    assert.equal(kept.used().kept, 4 * MB);
    kept.worker('reader', 5000 * MB);
    shelf.set(11, [body(11)]);
    assert.equal(kept.used().kept, MB);
    assert.ok(shelf.has(11));
    kept.clear();
    assert.equal(kept.used().kept, 0);
});

test('several histories share the room', () => {
    const kept = roomFor(4);
    const one = kept.shelf();
    const two = kept.shelf((key) => key / 100);
    for (let k = 0; k < 4; k++) one.set(k, [body(k)]);
    two.set(100, [body(50)]);
    assert.equal(kept.used().kept, 4 * MB);
    assert.ok(two.has(100) && one.has(3) && !one.has(0));
});

test('a step let go of is worked out again, the same', async () => {
    const asked = [];
    const kept = roomFor(3);
    const state = newestOnly(async (k) => { asked.push(k); return [body(k)]; }, kept.shelf());
    for (const k of [0, 1, 2, 3, 4, 4, 3, 0]) assert.equal((await state(k))[0].triangles[7], k);
    assert.deepEqual(asked, [0, 1, 2, 3, 4, 0]);
});

test('a step asked for twice at once is worked out once', async () => {
    const asked = [];
    const state = newestOnly(async (k) => { asked.push(k); return k; });
    const [one, same, left, newest, too] = [state(1), state(1), state(2), state(3), state(3)];
    await assert.rejects(left, /superseded/);
    assert.deepEqual(await Promise.all([one, same, newest, too]), [1, 1, 3, 3]);
    assert.deepEqual(asked, [1, 3]);
});

test('takes less on a small device', () => {
    const GB = 2 ** 30;
    // Firefox and Safari don't say.
    assert.equal(mostMemory({}), 3 * GB);
    assert.equal(mostMemory({ deviceMemory: 8, maxTouchPoints: 5 }), 3 * GB);
    assert.equal(mostMemory({ deviceMemory: 4 }), GB);
    assert.ok(mostMemory({ maxTouchPoints: 5 }) < GB);
});

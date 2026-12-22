// Zstandard inside an archive, which Fusion's files use.

import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipEntry } from '../src/core/zip.js';

// A frame of blocks, each [kind, content, length]: 0 for bytes as they are,
// 1 for one byte repeated.
function frame(blocks) {
    const total = blocks.reduce((n, [, , length]) => n + length, 0);
    const size = [total & 255, (total >> 8) & 255, (total >> 16) & 255, total >>> 24];
    return [0x28, 0xb5, 0x2f, 0xfd, 0xa0, ...size, ...blocks.flatMap(([kind, content, length], k) => {
        const head = (k === blocks.length - 1 ? 1 : 0) | (kind << 1) | (length << 3);
        return [head & 255, (head >> 8) & 255, head >> 16, ...content];
    })];
}
const entry = (raw, size) => ({ method: 93, raw: Uint8Array.from(raw), size });

test('unpacks frame after frame, whatever length the archive gives', async () => {
    const note = [0x50, 0x2a, 0x4d, 0x18, 2, 0, 0, 0, 9, 9];
    const raw = [...frame([[0, [1, 2, 3], 3], [1, [7], 100000]]), ...note, ...frame([[0, [4], 1]])];
    for (const size of [100004, 0, 10, 4000000000]) {
        const out = await unzipEntry(entry(raw, size));
        assert.equal(out.length, 100004);
        assert.deepEqual([...out.subarray(0, 4), out[100002], out[100003]], [1, 2, 3, 7, 7, 4]);
    }
});

test('unpacks more than a piece at a time', async () => {
    const blocks = Array.from({ length: 30 }, (_, k) => [1, [k], 131072]);
    const out = await unzipEntry(entry(frame(blocks), 30 * 131072));
    assert.equal(out.length, 30 * 131072);
    blocks.forEach(([, [value]], k) => { assert.equal(out[k * 131072], value); assert.equal(out[(k + 1) * 131072 - 1], value); });
});

test('says what is wrong with damaged data', async () => {
    await assert.rejects(unzipEntry(entry(frame([[0, [1, 2, 3], 3]]).slice(0, -2), 3)), { message: 'unexpected EOF' });
    await assert.rejects(unzipEntry(entry([1, 2, 3, 4, 5, 6, 7, 8], 3)), { message: 'invalid zstd data' });
});

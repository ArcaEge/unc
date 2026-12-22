// Zstandard, unpacked in Rust (crates/wasm/src/zstd.rs), about twice as fast
// as in JavaScript.

import { exportsOf } from './module.js';

// The data unpacked, or null where it can't be. `size` is how long it should
// come out, as the archive says: a guess to start from, not trusted.
export function unzstd(packed, size) {
    const e = exportsOf();
    const at = e.bytes(packed.length);
    new Uint8Array(e.memory.buffer, at, packed.length).set(packed);
    e.zstd_open();
    let out = new Uint8Array(Math.min(size, packed.length * 64 + 65536));
    let length = 0;
    for (;;) {
        const n = e.zstd_next();
        if (n < 0) return null;
        if (n === 0) break;
        if (length + n > out.length) {
            const grown = new Uint8Array(Math.max(length + n, Math.min(size, out.length * 2)));
            grown.set(out.subarray(0, length));
            out = grown;
        }
        out.set(new Uint8Array(e.memory.buffer, e.text(), n), length);
        length += n;
    }
    return length === out.length ? out : out.slice(0, length);
}

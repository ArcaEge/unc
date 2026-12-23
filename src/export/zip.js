// Writes a zip archive.

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });

// `files` are [name, pieces of text or bytes]. Gives the archive in pieces.
export async function makeZip(files) {
    const out = [];
    const list = [];
    let at = 0;
    for (const [name, pieces] of files) {
        const parts = pieces.map((piece) => (typeof piece === 'string' ? new TextEncoder().encode(piece) : piece));
        let crc = ~0;
        let size = 0;
        for (const part of parts) {
            size += part.length;
            for (let k = 0; k < part.length; k++) crc = TABLE[(crc ^ part[k]) & 255] ^ (crc >>> 8);
        }
        const whole = new Blob(parts);
        const packed = typeof CompressionStream === 'undefined' ? null : new Uint8Array(await new Response(whole.stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
        const data = packed || new Uint8Array(await whole.arrayBuffer());
        const label = new TextEncoder().encode(name);
        // The version, flags (names are UTF-8), method, time and date (the
        // first day a zip can have), then the sums and lengths.
        const shared = [[20, 2], [0x800, 2], [packed ? 8 : 0, 2], [0, 2], [33, 2], [~crc >>> 0, 4], [data.length, 4], [size, 4], [label.length, 2], [0, 2]];
        list.push({ label, shared, at });
        const head = record([[0x04034b50, 4], ...shared]);
        out.push(head, label, data);
        at += head.length + label.length + data.length;
    }
    const start = at;
    for (const { label, shared, at: where } of list) {
        const entry = record([[0x02014b50, 4], [20, 2], ...shared, [0, 2], [0, 2], [0, 2], [0, 4], [where, 4]]);
        out.push(entry, label);
        at += entry.length + label.length;
    }
    out.push(record([[0x06054b50, 4], [0, 2], [0, 2], [list.length, 2], [list.length, 2], [at - start, 4], [start, 4], [0, 2]]));
    return out;
}

function record(fields) {
    const bytes = new Uint8Array(fields.reduce((sum, [, size]) => sum + size, 0));
    let at = 0;
    for (const [value, size] of fields) for (let k = 0; k < size; k++) bytes[at++] = Math.floor(value / 2 ** (8 * k)) & 255;
    return bytes;
}

// Reads .zip archives, which Fusion, FreeCAD and 3MF files are too.

import { decompress } from 'fzstd';
import { ready } from '../kernels/module.js';
import { unzstd } from '../kernels/zstd.js';
import { unlzma } from './lzma.js';

const utf8 = new TextDecoder();

// The archive's entries by name. Fusion writes small archives, and so do most
// people zipping a project; ZIP64 (over 4 GB or 65535 entries) is refused, and
// only the central directory is trusted for sizes.
export function listZip(bytes) {
    try {
        return readZipList(bytes);
    } catch (error) {
        // A record that points past the end is a damaged archive.
        if (error instanceof RangeError) throw new Error("it's damaged, or isn't the kind of file its name says");
        throw error;
    }
}
function readZipList(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
        if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
    }
    if (end < 0) throw new Error("it's damaged, or isn't the kind of file its name says");
    let count = view.getUint16(end + 10, true);
    let at = view.getUint32(end + 16, true);
    // Past 65535 entries or 4 GB the real numbers are in a ZIP64 record,
    // found through the locator just before the end record.
    const big = (offset) => Number(view.getBigUint64(offset, true));
    if ((count === 0xffff || at === 0xffffffff) && end >= 20 && view.getUint32(end - 20, true) === 0x07064b50) {
        const record = big(end - 12);
        if (record + 56 > bytes.length || view.getUint32(record, true) !== 0x06064b50) throw new Error('its ZIP64 record is damaged');
        count = big(record + 32);
        at = big(record + 48);
    }
    // (65535 entries is a legal count by itself; an offset past the end isn't.)
    if (at === 0xffffffff || at >= bytes.length) throw new Error("its ZIP64 record couldn't be found");
    const entries = new Map();
    for (let n = 0; n < count && view.getUint32(at, true) === 0x02014b50; n++) {
        const flags = view.getUint16(at + 8, true);
        const method = view.getUint16(at + 10, true);
        const time = view.getUint16(at + 12, true);
        const date = view.getUint16(at + 14, true);
        let packed = view.getUint32(at + 20, true);
        let size = view.getUint32(at + 24, true);
        const nameLength = view.getUint16(at + 28, true);
        const extraLength = view.getUint16(at + 30, true);
        const skip = nameLength + extraLength + view.getUint16(at + 32, true);
        let header = view.getUint32(at + 42, true);
        // A ZIP64 entry keeps its large numbers in an extra field, in this
        // order, for just the ones marked 0xffffffff.
        if (size === 0xffffffff || packed === 0xffffffff || header === 0xffffffff) {
            for (let x = at + 46 + nameLength; x + 4 <= at + 46 + nameLength + extraLength;) {
                const id = view.getUint16(x, true);
                const length = view.getUint16(x + 2, true);
                if (id === 1) {
                    let y = x + 4;
                    if (size === 0xffffffff) { size = big(y); y += 8; }
                    if (packed === 0xffffffff) { packed = big(y); y += 8; }
                    if (header === 0xffffffff) header = big(y);
                    break;
                }
                x += 4 + length;
            }
        }
        const name = entryName(bytes, at, nameLength, flags);
        at += 46 + skip;
        if (name.endsWith('/')) continue;
        const data = header + 30 + view.getUint16(header + 26, true) + view.getUint16(header + 28, true);
        entries.set(name, { method, size, encrypted: Boolean(flags & 1), raw: bytes.subarray(data, data + packed), saved: dosTime(date, time) });
    }
    return entries;
}

// An entry's name is UTF-8 when its flag says so. Otherwise it is in the
// old DOS code page, which Windows' own zipping still uses for names with
// accents; an Info-ZIP Unicode path field, where there is one, wins.
const CP437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
function entryName(bytes, at, nameLength, flags) {
    const raw = bytes.subarray(at + 46, at + 46 + nameLength);
    if (flags & 0x800 || raw.every((b) => b < 0x80)) return utf8.decode(raw);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const extraEnd = at + 46 + nameLength + view.getUint16(at + 30, true);
    for (let x = at + 46 + nameLength; x + 4 <= extraEnd;) {
        const id = view.getUint16(x, true);
        const length = view.getUint16(x + 2, true);
        if (id === 0x7075 && length > 5) return utf8.decode(bytes.subarray(x + 9, x + 4 + length));
        x += 4 + length;
    }
    // Names written as UTF-8 without the flag (common from macOS and Linux)
    // decode cleanly; anything else is read as DOS.
    try { return new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { /* not UTF-8 */ }
    return Array.from(raw, (b) => (b < 0x80 ? String.fromCharCode(b) : CP437[b - 0x80])).join('');
}

// A zip entry's MS-DOS date and time (local to whoever saved it, to two
// seconds) as "YYYY-MM-DD HH:MM", or null where it is unset.
function dosTime(date, time) {
    if (!date) return null;
    const pad = (n) => String(n).padStart(2, '0');
    const year = 1980 + (date >> 9);
    const month = (date >> 5) & 15;
    const day = date & 31;
    if (!month || month > 12 || !day) return null;
    return `${year}-${pad(month)}-${pad(day)} ${pad(time >> 11)}:${pad((time >> 5) & 63)}`;
}

// What else a zip can be compressed with, for saying so.
const OTHERS = { 9: 'Deflate64', 12: 'bzip2', 95: 'XZ', 98: 'PPMd' };

// One entry's bytes, unpacked. Fusion compresses with Zstandard (method 93).
export async function unzipEntry(entry) {
    if (entry.method === 0) return entry.raw;
    if (entry.method === 8) {
        const stream = new Blob([entry.raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    if (entry.method === 93) {
        // Rust unpacks it. What Rust can't goes to fzstd, which gets more out
        // of a damaged file, or says what is wrong with it.
        const out = await ready().then(() => unzstd(entry.raw, entry.size)).catch(() => null);
        return out || decompress(entry.raw);
    }
    if (entry.method === 14) return unlzma(entry.raw, entry.size);
    const name = OTHERS[entry.method];
    throw new Error(`it's compressed in a way that can't be read here${name ? ` (${name})` : ''}, so unzip it first`);
}

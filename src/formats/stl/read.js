// STL files, text or binary: bare triangle meshes, in millimetres.

import { design, meshBody } from '../../core/bodies.js';

// Triangles from a binary or text STL, in millimetres, and a colour per
// triangle where a binary file stores them in its spare two bytes.
function stlTriangles(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const head = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 1024)));
    const looksText = /^\s*solid\b/.test(head) && /facet\s+normal/.test(head);
    if (bytes.length >= 84) {
        const count = view.getUint32(80, true);
        // Some exporters pad the end, or write "solid" in a binary header,
        // so a size that fits and no text facets is enough to call it binary.
        if (count === 0 && bytes.length === 84) return { raw: new Float32Array(0), colours: null };
        const fits = count > 0 && 84 + count * 50 <= bytes.length;
        if (fits && (84 + count * 50 === bytes.length || !looksText)) {
            const out = new Float32Array(count * 9);
            for (let t = 0; t < count; t++) {
                for (let v = 0; v < 9; v++) out[t * 9 + v] = view.getFloat32(84 + t * 50 + 12 + v * 4, true);
            }
            return { raw: out, colours: stlColours(bytes, view, count) };
        }
    }
    const text = new TextDecoder().decode(bytes);
    if (!/^\s*solid/.test(text)) throw new Error("it isn't an STL file this preview can read");
    // A text STL can hold several named solids, each a body of its own.
    const solids = [];
    for (const [, name, body] of text.matchAll(/^\s*solid[ \t]*([^\r\n]*)([\s\S]*?)(?:^\s*endsolid\b[^\r\n]*|$(?![\s\S]))/gm)) {
        const values = [];
        for (const match of body.matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) values.push(+match[1], +match[2], +match[3]);
        if (values.length && values.length % 9 === 0) solids.push({ name: name.trim(), raw: Float32Array.from(values) });
    }
    if (!solids.length) throw new Error("its triangles couldn't be read");
    return { raw: solids[0].raw, colours: null, solids };
}

// Two old conventions for colour in a binary STL's attribute bytes, five
// bits a channel: Materialise writes "COLOR=" in the header and clears the
// top bit on a coloured triangle, red in the low bits; VisCAM and SolidView
// set the top bit, blue in the low bits. Anything else is no colour.
function stlColours(bytes, view, count) {
    const header = new TextDecoder('latin1').decode(bytes.subarray(0, 80));
    const materialise = header.indexOf('COLOR=');
    let base = null;
    if (materialise >= 0 && materialise + 10 <= 80) base = [0, 1, 2].map((k) => bytes[materialise + 6 + k] / 255);
    const colours = new Float32Array(count * 3);
    let any = false;
    let first = -1;
    let same = true;
    for (let t = 0; t < count; t++) {
        const a = view.getUint16(84 + t * 50 + 48, true);
        if (first < 0) first = a; else if (a !== first) same = false;
        const five = (shift) => ((a >> shift) & 31) / 31;
        let rgb = null;
        if (base) rgb = a & 0x8000 ? base : [five(0), five(5), five(10)];
        else if (a & 0x8000) rgb = [five(10), five(5), five(0)];
        if (rgb) { any = true; colours.set(rgb, t * 3); } else colours.set([0.63, 0.63, 0.63], t * 3);
    }
    // All black or all white on every triangle is an exporter filling the
    // bytes in, not a colour anyone chose; one other colour throughout is.
    if (same && !base && [0, 0x7fff, 0x8000, 0xffff].includes(first)) return null;
    return any ? colours : null;
}

export function readStlFile(buffer) {
    const { raw, colours, solids } = stlTriangles(new Uint8Array(buffer));
    if (!raw.length) throw new Error('it has no triangles');
    const parts = solids || [{ name: '', raw }];
    return design(parts.map((part, k) => {
        for (let v = 0; v < part.raw.length; v++) part.raw[v] *= 0.1;
        return meshBody(part.raw, part.name || (parts.length > 1 ? `Mesh ${k + 1}` : 'Mesh'), solids ? null : colours);
    }));
}

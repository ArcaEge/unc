// The meshes SolidWorks draws a part with.

import { appearances } from './appearances.js';

// Metres to Fusion's centimetres, unc's unit too.
export const TO_CM = [100, 0, 0, 0, 0, 100, 0, 0, 0, 0, 100, 0];

// A block: u32 bytes per item, u32 type (8 for whole numbers, 100 for
// points), u32 2, u32 count, then the items.
function block(view, at) {
    if (at + 16 > view.byteLength) return null;
    const stride = view.getUint32(at, true);
    const type = view.getUint32(at + 4, true);
    const count = view.getUint32(at + 12, true);
    if (view.getUint32(at + 8, true) !== 2 || !stride || stride > 64) return null;
    const end = at + 16 + stride * count;
    if (end > view.byteLength) return null;
    return { stride, type, count, start: at + 16, end };
}

// Every face: its strip lengths, then as many corners, then as many normals.
export function readFaces(lists) {
    const view = new DataView(lists.buffer, lists.byteOffset, lists.byteLength);
    const faces = [];
    for (let at = 0; at + 48 < lists.length;) {
        const strips = block(view, at);
        if (!strips || strips.stride !== 4 || strips.type !== 8 || !strips.count || strips.count > 100000) { at++; continue; }
        const lengths = [];
        let corners = 0;
        for (let k = 0; k < strips.count; k++) {
            const length = view.getUint32(strips.start + k * 4, true);
            lengths.push(length);
            corners += length;
        }
        const points = block(view, strips.end);
        const normals = points && block(view, points.end);
        if (corners < 3 || !points || points.stride !== 12 || points.type !== 100 || points.count !== corners
            || !normals || normals.stride !== 12 || normals.type !== 100 || normals.count !== corners) { at++; continue; }
        faces.push({
            at,
            lengths,
            position: new Float32Array(lists.buffer.slice(lists.byteOffset + points.start, lists.byteOffset + points.end)),
            normal: new Float32Array(lists.buffer.slice(lists.byteOffset + normals.start, lists.byteOffset + normals.end)),
        });
        at = normals.end;
    }
    return faces;
}

// Each face's colour. The part's own appearance comes first, before any
// face; after that, an appearance is written after the faces it covers, so
// a face takes the first one after it, and the part's where none follows.
export function faceColours(lists, faces) {
    const marks = appearances(lists).filter((mark) => mark.rgb);
    const first = faces.length ? faces[0].at : 0;
    const own = marks.find((mark) => mark.at < first)?.rgb || null;
    return faces.map((face) => marks.find((mark) => mark.at > face.at)?.rgb || own);
}

// Puts the faces' colours on a body built by bodyFrom from those faces:
// one colour for all of it, or one per corner where they differ.
export function paint(body, colours) {
    const used = colours.filter(Boolean);
    if (!used.length) return body;
    if (new Set(colours.map(String)).size === 1) {
        body.color = used[0];
        return body;
    }
    const fallback = used[0];
    body.colors = new Float32Array(body.triangles.length);
    body.faceStarts.forEach((start, f) => {
        const end = f + 1 < body.faceStarts.length ? body.faceStarts[f + 1] : body.triangles.length / 9;
        const rgb = colours[f] || fallback;
        for (let v = start * 3; v < end * 3; v++) body.colors.set(rgb, v * 3);
    });
    return body;
}

// The faces as one mesh, each strip turned into triangles. A face too small
// to hold a triangle is left out, and so is its colour.
export function meshOf(faces, colours = null) {
    let corners = 0;
    let triangles = 0;
    for (const face of faces) {
        corners += face.position.length / 3;
        for (const length of face.lengths) triangles += Math.max(0, length - 2);
    }
    const position = new Float32Array(corners * 3);
    const normal = new Float32Array(corners * 3);
    const index = new Uint32Array(triangles * 3);
    const ranges = [];
    const kept = [];
    let base = 0;
    let t = 0;
    faces.forEach((face, f) => {
        position.set(face.position, base * 3);
        normal.set(face.normal, base * 3);
        const first = t;
        let start = base;
        for (const length of face.lengths) {
            for (let k = 0; k + 2 < length; k++) {
                const a = start + k;
                // Every other triangle of a strip turns the other way.
                index.set(k % 2 ? [a + 1, a, a + 2] : [a, a + 1, a + 2], t * 3);
                t++;
            }
            start += length;
        }
        if (t > first) {
            ranges.push([first, t - 1]);
            kept.push(colours ? colours[f] : null);
        }
        base += face.position.length / 3;
    });
    return { position, normal, index, faces: ranges, colours: kept };
}

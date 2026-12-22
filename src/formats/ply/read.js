// PLY meshes, text or binary: 3D scans and some exports.

import { design, meshBody } from '../../core/bodies.js';

// A PLY mesh (3D scans, and some CAD and slicer exports), text or binary:
// its vertices, with colours where it has them, and its faces as triangles.
const PLY_TYPES = {
    char: ['Int8', 1], int8: ['Int8', 1], uchar: ['Uint8', 1], uint8: ['Uint8', 1],
    short: ['Int16', 2], int16: ['Int16', 2], ushort: ['Uint16', 2], uint16: ['Uint16', 2],
    int: ['Int32', 4], int32: ['Int32', 4], uint: ['Uint32', 4], uint32: ['Uint32', 4],
    float: ['Float32', 4], float32: ['Float32', 4], double: ['Float64', 8], float64: ['Float64', 8],
};
export function readPlyFile(buffer) {
    const bytes = new Uint8Array(buffer);
    const headText = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 65536)));
    const end = headText.search(/end_header\r?\n/);
    if (!headText.startsWith('ply') || end < 0) throw new Error("it isn't a PLY file this preview can read");
    const bodyAt = end + headText.slice(end).indexOf('\n') + 1;
    const format = /^format\s+(\S+)/m.exec(headText)?.[1];
    const elements = [];
    for (const line of headText.slice(0, end).split(/\r?\n/)) {
        const words = line.trim().split(/\s+/);
        if (words[0] === 'element') elements.push({ name: words[1], count: Number(words[2]), properties: [] });
        else if (words[0] === 'property' && elements.length) {
            elements[elements.length - 1].properties.push(words[1] === 'list'
                ? { list: true, countType: words[2], type: words[3], name: words[4] }
                : { type: words[1], name: words[2] });
        }
    }
    // Colours as 0 to 1: whole-number channels over their largest value.
    const vertexProps = elements.find((e) => e.name === 'vertex')?.properties || [];
    if (!['x', 'y', 'z'].every((axis) => vertexProps.some((p) => p.name === axis))) throw new Error('its vertices have no x, y and z');
    const MAX = { char: 127, int8: 127, uchar: 255, uint8: 255, short: 32767, int16: 32767, ushort: 65535, uint16: 65535, int: 2147483647, int32: 2147483647, uint: 4294967295, uint32: 4294967295 };
    const channel = (name) => vertexProps.find((p) => p.name === name);
    const colourScale = ['red', 'green', 'blue'].every(channel) ? (MAX[channel('red').type] || 1) : 0;
    const vertices = [];
    const shades = [];
    const faces = [];
    if (format === 'ascii') {
        const tokens = new TextDecoder().decode(bytes.subarray(bodyAt)).split(/\s+/).filter(Boolean);
        let at = 0;
        for (const element of elements) {
            for (let k = 0; k < element.count; k++) {
                const row = {};
                for (const p of element.properties) {
                    if (p.list) { const n = Number(tokens[at++]); row[p.name] = tokens.slice(at, at + n).map(Number); at += n; }
                    else row[p.name] = Number(tokens[at++]);
                }
                take(element.name, row);
            }
        }
    } else if (format === 'binary_little_endian' || format === 'binary_big_endian') {
        const little = format === 'binary_little_endian';
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        let at = bodyAt;
        const read = (type) => {
            const [kind, size] = PLY_TYPES[type] || [];
            if (!kind) throw new Error(`its ${type} values can't be read`);
            if (at + size > bytes.length) throw new Error('it is cut short');
            const value = view[`get${kind}`](at, little);
            at += size;
            return value;
        };
        for (const element of elements) {
            for (let k = 0; k < element.count; k++) {
                const row = {};
                for (const p of element.properties) {
                    if (p.list) { const n = read(p.countType); row[p.name] = Array.from({ length: n }, () => read(p.type)); }
                    else row[p.name] = read(p.type);
                }
                take(element.name, row);
            }
        }
    } else {
        throw new Error("it's a PLY file in a form this preview can't read");
    }
    function take(name, row) {
        if (name === 'vertex') {
            vertices.push(row.x * 0.1, row.y * 0.1, row.z * 0.1);
            shades.push(colourScale ? [row.red / colourScale, row.green / colourScale, row.blue / colourScale] : null);
        } else if (name === 'face') {
            faces.push(row.vertex_indices || row.vertex_index || []);
        }
    }
    const count = vertices.length / 3;
    const positions = [];
    const colours = [];
    let coloured = false;
    for (const face of faces) {
        for (let k = 1; k + 1 < face.length; k++) {
            const corners = [face[0], face[k], face[k + 1]];
            if (!corners.every((v) => v >= 0 && v < count)) continue;
            for (const v of corners) positions.push(vertices[v * 3], vertices[v * 3 + 1], vertices[v * 3 + 2]);
            const own = corners.map((v) => shades[v]);
            const shade = own.every(Boolean) ? [0, 1, 2].map((i) => (own[0][i] + own[1][i] + own[2][i]) / 3) : null;
            if (shade) coloured = true;
            colours.push(...(shade || [0.63, 0.63, 0.63]));
        }
    }
    if (!positions.length) throw new Error(count ? 'it is a point cloud with no faces to draw' : 'it has no faces');
    return design([meshBody(Float32Array.from(positions), 'Mesh', coloured ? Float32Array.from(colours) : null)]);
}

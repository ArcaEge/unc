// Bodies as meshes: binary STL, and 3MF with names and colours. Both are in
// millimetres, and have no gaps where a body's faces meet.

import { mended } from './facets.js';
import { makeZip } from './zip.js';

// Lengths are in centimetres here.
const MM = 10;

// `parts` are { name, bodies }, as writeStep takes them. All the bodies are one
// mesh in an STL.
export async function writeStl(parts, { name = 'Design', onBody = () => {} } = {}) {
    const pieces = [];
    let count = 0;
    for (const { bodies } of parts) {
        for (const body of bodies) {
            await onBody(body);
            const { points, corners } = mended(body.triangles);
            const bytes = new ArrayBuffer((corners.length / 3) * 50);
            const view = new DataView(bytes);
            for (let t = 0; t * 3 < corners.length; t++) {
                const [a, b, c] = [0, 1, 2].map((k) => points[corners[t * 3 + k]]);
                const [u, v] = [b, c].map((p) => p.map((x, k) => x - a[k]));
                const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
                const size = Math.hypot(...n) || 1;
                n.forEach((x, k) => view.setFloat32(t * 50 + k * 4, x / size, true));
                [a, b, c].forEach((p, j) => p.forEach((x, k) => view.setFloat32(t * 50 + 12 + j * 12 + k * 4, x * MM, true)));
            }
            count += corners.length / 3;
            pieces.push(new Uint8Array(bytes));
        }
    }
    if (!count) throw new Error('there is nothing to write');
    // (A header that starts with "solid" is taken for a text STL.)
    const head = new Uint8Array(84);
    head.set(new TextEncoder().encode(`STL ${name.replace(/[^\x20-\x7e]/g, '_')} (mm)`.slice(0, 80)));
    new DataView(head.buffer).setUint32(80, count, true);
    return { pieces: [head, ...pieces], flat: [] };
}

const xml = (text) => String(text ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const hex = (rgb) => `#${Array.from(rgb).slice(0, 3).map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
const number = (x) => String(Number((x * MM).toFixed(5)));
const PLAIN = [0.63, 0.63, 0.63];

// Each body is an object of its own, named for its part too where there are
// several.
export async function writeThreeMf(parts, { name = 'Design', onBody = () => {} } = {}) {
    const colours = new Map();
    const colourOf = (rgb) => { const key = hex(rgb || PLAIN); if (!colours.has(key)) colours.set(key, colours.size); return colours.get(key); };
    const objects = [];
    const items = [];
    // The colours are 1, so the objects start after.
    let id = 1;
    for (const part of parts) {
        for (const body of part.bodies) {
            await onBody(body);
            const { points, corners, from } = mended(body.triangles);
            if (!corners.length) continue;
            const label = parts.length < 2 ? body.name : part.bodies.length < 2 ? part.name : `${part.name} ${body.name}`;
            const main = colourOf(body.color);
            const pieces = [`<object id="${++id}" type="model" name="${xml(label)}" pid="1" pindex="${main}"><mesh><vertices>`];
            pieces.push(points.map((p) => `<vertex x="${number(p[0])}" y="${number(p[1])}" z="${number(p[2])}"/>`).join(''), '</vertices><triangles>');
            const own = (t) => { const at = from[t] * 9; const one = colourOf(body.colors.subarray(at, at + 3)); return one === main ? '' : ` pid="1" p1="${one}"`; };
            const lines = [];
            for (let t = 0; t * 3 < corners.length; t++) lines.push(`<triangle v1="${corners[t * 3]}" v2="${corners[t * 3 + 1]}" v3="${corners[t * 3 + 2]}"${body.colors ? own(t) : ''}/>`);
            pieces.push(lines.join(''), '</triangles></mesh></object>\n');
            objects.push(pieces.join(''));
            items.push(id);
        }
    }
    if (!items.length) throw new Error('there is nothing to write');
    const materials = [...colours.keys()].map((colour) => `<base name="${colour}" displaycolor="${colour}"/>`).join('');
    const model = [
        `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n<metadata name="Title">${xml(name)}</metadata>\n<resources>\n<basematerials id="1">${materials}</basematerials>\n`,
        ...objects,
        `</resources>\n<build>${items.map((k) => `<item objectid="${k}"/>`).join('')}</build>\n</model>\n`,
    ];
    return {
        pieces: await makeZip([
            ['[Content_Types].xml', ['<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>']],
            ['_rels/.rels', ['<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>']],
            ['3D/3dmodel.model', model],
        ]),
        flat: [],
    };
}

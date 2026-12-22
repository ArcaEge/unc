// OBJ meshes and their .mtl material libraries.

import { design, meshBody } from '../../core/bodies.js';

// Reads a Wavefront OBJ: each object or group a body (polygons fanned into
// triangles), in millimetres, as slicers and most CAD programs export it.
// The material libraries an OBJ names (mtllib), to look up beside it.
export function objLibraries(buffer) {
    const text = new TextDecoder().decode(new Uint8Array(buffer).subarray(0, 1048576));
    // Several may share a line, separated by spaces; a space inside a name
    // is written with a backslash before it.
    return [...text.matchAll(/^[ \t]*mtllib[ \t]+(.+?)\s*$/gm)]
        .flatMap((m) => m[1].replace(/\\ /g, '\u0000').split(/\s+/))
        .map((name) => name.replace(/\u0000/g, ' ').split(/[\\/]/).pop())
        .filter(Boolean);
}

// An MTL file's diffuse colours (Kd), by material name.
export function readMtl(buffer) {
    const colours = new Map();
    let name = null;
    for (const line of new TextDecoder().decode(new Uint8Array(buffer)).split(/\r?\n/)) {
        const words = line.trim().split(/\s+/);
        if (words[0] === 'newmtl') name = words.slice(1).join(' ');
        else if (words[0] === 'Kd' && name !== null && words.length >= 4) {
            const rgb = words.slice(1, 4).map(Number);
            if (rgb.every((v) => v >= 0 && v <= 1)) colours.set(name, rgb);
        }
    }
    return colours;
}

// `materials`, from readMtl, colours the faces that use them.
export function readObjFile(buffer, materials = new Map()) {
    const text = new TextDecoder().decode(new Uint8Array(buffer));
    const vertices = [];
    // Colour per vertex (v x y z r g b, as scanners and MeshLab write).
    const shades = [];
    const groups = [];
    let current = null;
    let colour = null;
    let coloured = false;
    const start = (name) => { current = { name, positions: [], colours: [] }; groups.push(current); };
    // Polylines (l), which some exports hold alone, as a drawing.
    const strokes = [];
    const strokeStarts = [];
    for (const raw of text.split(/\r?\n/)) {
        // Leading spaces and tabs between words are allowed.
        // Most lines are plain; only odd ones (indented, tabs, double
        // spaces, a bare g or o) are tidied, to keep big files quick.
        let line = raw;
        const c = raw.charCodeAt(0);
        if (c === 32 || c === 9 || /^\S+(\t|\s\s)/.test(raw) || raw.endsWith('\r') || raw.endsWith(' ')) line = raw.trim().replace(/^(\S+)\s+/, '$1 ');
        if (line === 'g' || line === 'o') line += ' ';
        if (line.startsWith('l ')) {
            const count = vertices.length / 3;
            const ids = line.split('#')[0].trim().split(/\s+/).slice(1).map((token) => {
                const n = parseInt(token, 10);
                return n < 0 ? count + n : n - 1;
            }).filter((n) => n >= 0 && n < count);
            if (ids.length >= 2 && strokes.length < 6e6) {
                strokeStarts.push(strokes.length / 6);
                for (let k = 0; k + 1 < ids.length; k++) {
                    const [a, b] = [ids[k], ids[k + 1]];
                    strokes.push(vertices[a * 3], vertices[a * 3 + 1], vertices[a * 3 + 2], vertices[b * 3], vertices[b * 3 + 1], vertices[b * 3 + 2]);
                }
            }
        } else if (line.startsWith('v ')) {
            const [, x, y, z, r, g, b] = line.split(/\s+/);
            vertices.push(+x * 0.1, +y * 0.1, +z * 0.1);
            const rgb = b !== undefined ? [+r, +g, +b] : null;
            shades.push(rgb && rgb.every((v) => v >= 0 && v <= 1) ? rgb : null);
        } else if (line.startsWith('o ') || line.startsWith('g ')) {
            const name = line.slice(2).trim();
            if (!current || current.positions.length || current.name !== name) start(name);
        } else if (line.startsWith('usemtl ')) {
            colour = materials.get(line.slice(7).trim()) || null;
            coloured ||= Boolean(colour);
        } else if (line.startsWith('f ')) {
            if (!current) start('Mesh');
            const count = vertices.length / 3;
            const ids = line.split('#')[0].trim().split(/\s+/).slice(1).map((token) => {
                const n = parseInt(token, 10);
                return n < 0 ? count + n : n - 1;
            }).filter((n) => n >= 0 && n < count);
            for (let k = 1; k + 1 < ids.length; k++) {
                const corners = [ids[0], ids[k], ids[k + 1]];
                for (const v of corners) current.positions.push(vertices[v * 3], vertices[v * 3 + 1], vertices[v * 3 + 2]);
                // A triangle takes its corners' average where they have colours.
                const own = corners.map((v) => shades[v]);
                const shade = own.every(Boolean) ? [0, 1, 2].map((i) => (own[0][i] + own[1][i] + own[2][i]) / 3) : null;
                if (shade) coloured = true;
                // A scan's own colours over a default material beside them.
                current.colours.push(...(shade || colour || [0.63, 0.63, 0.63]));
            }
        }
    }
    const bodies = groups.filter((g) => g.positions.length).map((g, k) => meshBody(Float32Array.from(g.positions), g.name || `Mesh ${k + 1}`,
        coloured ? Float32Array.from(g.colours) : null));
    if (!bodies.length && !strokes.length) throw new Error('it has no faces');
    const result = design(bodies);
    if (strokes.length) result.components[0].sketches = [{ name: 'Lines', lines: Float32Array.from(strokes), lineStarts: strokeStarts }];
    return result;
}

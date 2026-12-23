// A design saved with no display meshes (an older Fusion could), drawn from its
// exact shapes.

import { unzipEntry } from '../../core/zip.js';
import { kernelShape } from '../../export/kernel-shape.js';
import { readBrepShape } from './brep.js';
import { entryEnding, tagsIn, utf16 } from './bytes.js';
import { readComponents, readShapes } from './components.js';
import { meshBrep } from './exact.js';
import { bodyLook, surfaceArea } from './names.js';
import { multiply, place, readString, rotate } from './scene.js';

// The most exact geometry, unpacked, that is meshed as a design opens.
const LIMIT = 24 * 1048576;
const AT_ONCE = 4;
// An occurrence's record: its id, its component's, and where it is in the
// component it sits in, as row-major doubles, left out when it hasn't moved.
const ID = 7;
const COMPONENT = 25;
export const PLACE = 209;
// A component's record lists the occurrences in it about this far in, one every
// eleven bytes.
const LISTED = [600, 1400];
const STEP = 11;
// A place's record: its first id, and how far apart they are.
const PATH = 25;
const ENTRY = 15;

export function rigidAt(view, at) {
    if (at + 128 > view.byteLength) return null;
    const m = Array.from({ length: 16 }, (_, k) => view.getFloat64(at + k * 8, true));
    if (m[12] || m[13] || m[14] || m[15] !== 1 || !m.every((v) => Math.abs(v) < 1e6)) return null;
    if ([0, 4, 8].some((r) => Math.abs(Math.hypot(m[r], m[r + 1], m[r + 2]) - 1) > 1e-6)) return null;
    return [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, m[3], m[7], m[11], 1];
}

// (One that was taken away again leaves an id of zeros.)
const LOOK = /^(?!0{8}-)[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}/;
const GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// A component's name, which follows the second of two ids in its record, if it
// was ever given one.
function givenName(view, from, to) {
    let ids = 0;
    for (let at = from; at + 8 < to;) {
        const text = view.getUint8(at + 5) ? null : readString(view, at);
        if (!text || text.text.length < 2 || !/^[\p{L}\p{N}\p{P}\p{Zs}\p{S}]+$/u.test(text.text)) { at++; continue; }
        if (/^BREP\./.test(text.text)) return null;
        if (GUID.test(text.text)) ids++;
        else if (ids === 2) return text.text;
        at = text.end;
    }
    return null;
}

// The occurrences by id: { component, matrix }. Each Fusion numbers its record
// classes in its own way, so theirs is the one that names the most components, after a count of one.
export function readOccurrences(segment, components, root) {
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    const classes = new Map();
    for (const i of tagsIn(segment)) {
        if (i + PLACE > segment.length || segment[i + COMPONENT - 1] !== 1 || segment[i + COMPONENT - 5] !== 1) continue;
        const component = view.getUint32(i + COMPONENT, true);
        if (component === root || !components.has(component)) continue;
        const digits = String.fromCharCode(segment[i + 4], segment[i + 5], segment[i + 6]);
        if (!classes.has(digits)) classes.set(digits, new Map());
        const found = classes.get(digits);
        const id = view.getUint32(i + ID, true);
        if (!components.has(id) && !found.has(id)) found.set(id, { component, matrix: rigidAt(view, i + PLACE) });
    }
    const names = (found) => new Set([...found.values()].map(({ component }) => component)).size;
    return [...classes.values()].sort((a, b) => names(b) - names(a))[0] || new Map();
}

// Where everything ended up, in the design as a whole: records that list, in
// ascending order, the ids of a component and of the occurrences it is in, and
// then a place. What was moved after it was put in is only right here, and the
// last record of each is the newest.
function readPlaces(segment, view) {
    const places = new Map();
    for (const i of tagsIn(segment)) {
        if (i + PATH + 160 > segment.length || segment[i + PATH - 6] !== 1) continue;
        const count = view.getUint32(i + PATH - 5, true);
        if (count < 2 || count > 40) continue;
        const ids = [];
        for (let k = 0, at = i + PATH; k < count && at + 4 <= segment.length; k++, at += ENTRY) {
            const id = view.getUint32(at, true);
            if (segment[at - 1] !== 1 || id <= (ids.at(-1) ?? 0)) break;
            ids.push(id);
        }
        const at = i + PATH + ENTRY * count + 1;
        const matrix = ids.length === count && rigidAt(view, at);
        if (!matrix) continue;
        // The ids come once more, wider apart, then the appearance the
        // component has there, if it was given one.
        let look = null;
        for (let k = at + 128 + 26 * count; k < at + 240 + 26 * count && k + 76 < segment.length && !look; k++) {
            if (view.getUint32(k, true) < 36 || segment[k + 1] > 15 || segment[k + 5] || segment[k + 7]) continue;
            look = utf16.decode(segment.subarray(k + 4, k + 76)).match(LOOK)?.[0] || null;
        }
        places.set(ids.join(), { matrix, look });
    }
    return places;
}

// A design can keep its bodies in two B-rep files, one of them with the modelling
// history. Its component names that one, whose record leaves out which bodies are
// in it. The other's has them, in the same order, so it goes by that, where only
// one it could be is left. `files` are the components', `shapes` all there are.
export function findBodies(files, shapes) {
    const listing = (shape) => shape.bodies.some(Boolean);
    const without = files.filter(({ shape }) => !listing(shape));
    const spare = shapes.filter((shape) => listing(shape) && !files.some((file) => file.shape === shape));
    if (without.length === 1 && spare.length === 1) without[0].shape = spare[0];
}

// The design's components, each placed copy one, parents first, with the bodies
// its B-rep file has. Null when there is nothing to draw. `appearanceOf` gives
// a face's appearance by its material's id.
export async function drawExact(segment, entries, appearanceOf) {
    const design = readComponents(segment);
    if (!design) return null;
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    const { components, rootComponent } = design;
    const occurrences = readOccurrences(segment, components, rootComponent);
    const places = readPlaces(segment, view);
    const sections = [...components.values()].map((component) => component.section).filter((at) => at >= 0).sort((a, b) => a - b);
    const inside = new Map();
    const files = new Map();
    const shapesById = readShapes(segment, view);
    const listed = new Set([...shapesById.values()].flatMap((shape) => shape.bodies));
    const bodies = new Map();
    for (const i of tagsIn(segment)) {
        if (i + 80 > segment.length) break;
        const id = view.getUint32(i + ID, true);
        if (listed.has(id) && !bodies.has(id)) bodies.set(id, i);
    }
    for (const component of components.values()) {
        if (component.section < 0) continue;
        const next = sections.find((at) => at > component.section) ?? segment.length;
        const held = [];
        for (let at = component.section + LISTED[0]; at + 4 <= Math.min(next, component.section + LISTED[1]) && !held.length; at++) {
            for (let k = at; k + 4 <= next; k += STEP) {
                const id = view.getUint32(k, true);
                if (!occurrences.has(id) || held.includes(id)) break;
                held.push(id);
            }
        }
        inside.set(component.id, held);
        component.name = givenName(view, component.section + 100, Math.min(next, component.section + 1400)) || component.name;
        let shape = null;
        for (let at = component.section + LISTED[0]; at + 4 <= Math.min(next, component.section + LISTED[1]) && !shape; at++) shape = shapesById.get(view.getUint32(at, true));
        const entry = shape && entryEnding(entries, shape.name);
        if (entry) files.set(component.id, { entry, shape });
    }
    findBodies([...files.values()], [...shapesById.values()]);
    for (const file of files.values()) {
        file.looks = file.shape.bodies.map((body) => (body && bodies.has(body) ? bodyLook(segment, view, bodies.get(body) + ID)?.id ?? null : null));
    }
    if (!files.size || [...files.values()].reduce((sum, { entry }) => sum + entry.size, 0) > LIMIT) return null;
    // The biggest first, a few at once.
    const shapes = new Map();
    const waiting = [...files].sort(([, a], [, b]) => b.entry.size - a.entry.size);
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        for (let next; (next = waiting.shift());) {
            const [id, { entry, looks }] = next;
            try {
                const bodies = await meshBrep(await unzipEntry(entry));
                shapes.set(id, bodies.map((body, k) => body && { ...body, k, look: looks[k] || null }).filter((body) => body?.triangles.length));
            } catch { /* the rest are still worth drawing */ }
        }
    }));
    // The last file read is kept, as its other bodies are likely to be next.
    let last = {};
    const readShape = async (entry, k) => {
        if (last.entry !== entry) last = { entry, bytes: unzipEntry(entry) };
        return readBrepShape(await last.bytes, k);
    };
    const list = [];
    const add = (id, matrix, look, parent, path) => {
        const component = components.get(id);
        const here = list.length;
        list.push({
            name: parent === null && id === rootComponent ? null : component.name, component, matrix, parent, sketches: [], planes: [],
            // Its bodies' exact shapes, by their place in the list, put where
            // `placed` says.
            exact: async (at, placed) => {
                const { k } = shapes.get(id)[at];
                const numbers = await readShape(files.get(id).entry, k);
                return numbers && kernelShape(numbers, placed);
            },
            bodies: (shapes.get(id) || []).map((brep, k) => {
                const triangles = matrix ? place(brep.triangles.slice(), matrix) : brep.triangles;
                return {
                    name: `Body${k + 1}`, triangles, normals: matrix ? rotate(brep.normals.slice(), matrix) : brep.normals,
                    edges: matrix ? place(brep.edges.slice(), matrix) : brep.edges, edgeStarts: brep.edgeStarts, faceStarts: brep.faceStarts,
                    faceSurfaces: matrix ? undefined : brep.surfaces, fromBrep: true, area: surfaceArea(triangles),
                    appearance: look || brep.look, faceAppearances: Array.from(brep.faceStarts, (_, f) => appearanceOf(brep.faceMaterials?.[f])),
                };
            }),
        });
        if (path.length > 32) return;
        for (const occurrence of inside.get(id) || []) {
            const { component: child, matrix: own } = occurrences.get(occurrence);
            const along = [...path, occurrence];
            // (One put in later can leave out the outer occurrences it is in.)
            let placed = null;
            for (let from = 0; from < along.length && !placed; from++) placed = places.get([...along.slice(from), child].sort((a, b) => a - b).join());
            add(child, placed?.matrix || (matrix && own ? multiply(matrix, own) : own || matrix), placed?.look || null, id === rootComponent ? null : here, along);
        }
    };
    add(rootComponent, null, null, null, []);
    return list.some((component) => component.bodies.length) ? list : null;
}

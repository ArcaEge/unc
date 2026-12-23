// A design saved with no display meshes (an older Fusion could), drawn from its
// exact shapes.

import { unzipEntry } from '../../core/zip.js';
import { kernelShape } from '../../export/kernel-shape.js';
import { readBrepShape } from './brep.js';
import { copyBody } from './copies.js';
import { entryEnding, findUtf16, isTag, lookIdAt, tagsIn, utf16 } from './bytes.js';
import { readComponents, readShapes } from './components.js';
import { meshBrep } from './exact.js';
import { bodyLook, readBodies, surfaceArea } from './names.js';
import { multiply, readString } from './scene.js';

// The most exact geometry, unpacked, that is meshed as a design opens.
const LIMIT = 256 * 1048576;
const AT_ONCE = 4;
// An occurrence's record: its id, its component's, and where it is in the
// component it sits in, as row-major doubles, left out when it hasn't moved.
const ID = 7;
const COMPONENT = 25;
export const PLACE = 209;
// How far before its GUID a linked design's place is.
const LINK_PLACE = 136;
// A component's record lists the occurrences in it, somewhere past its name: how
// many, then one every eleven bytes. The first such list is of those there are
// now; ones after it are of what its steps made.
const LISTED = 400;
const STEP = 11;
// How far into its record a component's name and that list can be; and the list
// of its bodies and the id of what names its B-rep file, which come after a
// line for each occurrence.
const REACH = 2000;
const FAR = 60000;
// A place's record: its first id, and how far apart they are.
const PATH = 25;
const ENTRY = 15;
const BARE_LOOK = 28;
const LINKED_LOOK = 77;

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
        if (!components.has(id) && !found.has(id)) found.set(id, { component, matrix: rigidAt(view, i + PLACE), record: i });
    }
    const names = (found) => new Set([...found.values()].map(({ component }) => component)).size;
    return [...classes.values()].sort((a, b) => names(b) - names(a))[0] || new Map();
}

// Where every place (a 4x4 of doubles) in the segment is, in order. They end
// with three zeros and a one.
function placesIn(segment, view) {
    const found = [];
    for (let at = segment.indexOf(0x3f, 128); at >= 0; at = segment.indexOf(0x3f, at + 1)) {
        if (segment[at - 1] !== 0xf0) continue;
        let k = 2;
        while (k < 32 && !segment[at - k]) k++;
        if (k === 32 && rigidAt(view, at - 127)) found.push(at - 127);
    }
    return found;
}

// Newer files keep where an occurrence is somewhere else in its record, and
// that is where it was put. One that a joint or a drag has moved since has a
// record of all the places it has had in the design as a whole, oldest first.
// Before the first comes the id of a record that names a third, which names the
// occurrence. (All three are found by where the ids are: each file numbers its
// classes in its own way.) Sets each occurrence's `matrix`, and gives such lists
// by occurrence.
const NAMING = 120;
function readMoves(segment, view, occurrences) {
    const tags = tagsIn(segment);
    const at = placesIn(segment, view);
    const records = new Map();
    const idAt = (k) => (view.getUint32(k + 4, true) ? 0 : view.getUint32(k, true));
    for (const tag of tags) {
        const id = tag + ID + 8 <= segment.length ? idAt(tag + ID) : 0;
        if (id) (records.get(id) || records.set(id, []).get(id)).push(tag);
    }
    // The first record that one names.
    const named = (tag, end) => {
        for (let k = tag + 14; k + 9 < Math.min(end, tag + NAMING); k++) {
            const id = segment[k] === 1 ? idAt(k + 1) : 0;
            if (id > 20 && records.has(id)) return id;
        }
        return null;
    };
    const next = new Map(tags.map((tag, k) => [tag, tags[k + 1] ?? segment.length]));
    const owner = (id) => {
        for (const first of records.get(id) || []) {
            for (const second of records.get(named(first, next.get(first))) || []) {
                const occurrence = named(second, next.get(second));
                if (occurrences.has(occurrence)) return occurrence;
            }
        }
        return null;
    };
    const own = new Map([...occurrences].map(([id, { record }]) => [record, id]));
    const moves = new Map();
    let k = 0;
    for (const tag of tags) {
        while (k < at.length && at[k] < tag) k++;
        const from = k;
        while (k < at.length && at[k] < next.get(tag)) k++;
        if (from === k) continue;
        const occurrence = occurrences.get(own.get(tag));
        if (occurrence) occurrence.matrix ||= rigidAt(view, at[k - 1]);
        const first = at[from];
        if (k - from < 2 || segment[first - 12] !== 1 || first - 11 < tag) continue;
        const moved = owner(idAt(first - 11));
        if (moved !== null) (moves.get(moved) || moves.set(moved, []).get(moved)).push([rigidAt(view, first), rigidAt(view, at[k - 1])]);
    }
    return moves;
}
const near = (a, b) => a.every((v, k) => Math.abs(v - b[k]) < 1e-3);
const STILL = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

// Each time the design places another file (an XREF), by its occurrence's id:
// { guid, at, matrix }. Such an occurrence's record has, some way in, the GUID
// that `guids` knows the file by, right after where it is in the component it
// sits in.
export function readLinks(segment, guids) {
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    const links = new Map();
    for (const guid of guids) {
        for (let at = 0; (at = findUtf16(segment, guid, at, segment.length)) >= 0; at += guid.length * 2) {
            let start = at;
            while (start > at - 6000 && start > 0 && !isTag(segment, start)) start--;
            const id = isTag(segment, start) ? view.getUint32(start + ID, true) : null;
            if (id !== null && !links.has(id)) links.set(id, { guid, at, matrix: at >= LINK_PLACE ? rigidAt(view, at - LINK_PLACE) : null, record: start });
        }
    }
    return links;
}

// Which bodies had their light bulbs off, by id. Newer files have a record for
// each that ends with a GUID, whether it is hidden, a 1, and the body's id. Also
// gives the class of the bodies' own records, by which those that have none
// are known.
function readBulbs(segment, view) {
    const hidden = new Map();
    for (const tag of tagsIn(segment)) {
        let at = tag + 15;
        while (at < tag + 40 && at + 100 < segment.length && view.getUint32(at, true) !== 36) at++;
        const off = at + 100 < segment.length && view.getUint32(at, true) === 36 && segment[at + 77] === 1 && segment[at + 78] === 1 ? segment[at + 76] : 2;
        if (off < 2) hidden.set(view.getUint32(at + 79, true), off === 1);
    }
    const classes = new Map();
    const digits = (tag) => String.fromCharCode(segment[tag + 4], segment[tag + 5], segment[tag + 6]);
    const all = tagsIn(segment).filter((tag) => tag + ID + 8 <= segment.length && !view.getUint32(tag + ID + 4, true));
    for (const tag of all) if (hidden.has(view.getUint32(tag + ID, true))) classes.set(digits(tag), (classes.get(digits(tag)) || 0) + 1);
    const best = [...classes].sort((a, b) => b[1] - a[1])[0]?.[0];
    return { hidden, bodies: new Set(best ? all.filter((tag) => digits(tag) === best && namesItself(segment, view, tag)).map((tag) => view.getUint32(tag + ID, true)) : []) };
}

// The occurrences that were hidden or shown again, by id: whether each is hidden
// now. Each has a short record that names the two ends of its path, the
// component and the occurrence of it, and after a count and a zero, whether it
// is shown.
const BULB = 140;
export function readOff(segment, view, occurrences) {
    const off = new Map();
    const tags = tagsIn(segment);
    for (const [k, tag] of tags.entries()) {
        if (tag + 60 > segment.length || view.getUint32(tag + 20, true) !== 2 || segment[tag + 55] > 1) continue;
        const id = view.getUint32(tag + 40, true);
        const occurrence = occurrences.get(id);
        if (!occurrence || (tags[k + 1] ?? segment.length) - tag > BULB) continue;
        if (occurrence.guid || occurrence.component === view.getUint32(tag + 25, true)) off.set(id, !segment[tag + 55]);
    }
    return off;
}

// Whether the record at `tag` goes on to write its own id out, after an
// underscore, as a body's does.
function namesItself(segment, view, tag) {
    const id = `_${view.getUint32(tag + ID, true)}`;
    return findUtf16(segment, id, tag + ID, tag + 200) >= 0;
}

// The ids that a component's record, from `from`, lists: the first list
// that is all of `those`, its occurrences or its bodies.
function listOf(segment, view, from, to, those) {
    for (let at = from + LISTED; at + 4 < to; at++) {
        const count = view.getUint32(at, true);
        if (!count || count > 10000 || segment[at + 4] !== 1 || at + 4 + count * STEP > segment.length) continue;
        const held = [];
        for (let k = at + 4; held.length < count && segment[k] === 1 && !view.getUint32(k + 5, true); k += STEP) {
            const id = view.getUint32(k + 1, true);
            if (!those.has(id)) break;
            held.push(id);
        }
        if (held.length === count) return held;
    }
    return [];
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
        // One that goes on into a linked design ends with an id of that
        // design's, and then its GUID.
        if (ids.length === count - 1) {
            const own = lookIdAt(segment, view, at + LINKED_LOOK)?.id;
            if (own) places.set(`link ${ids.join()}`, { matrix: null, look: own });
        }
        if (ids.length !== count) continue;
        const matrix = rigidAt(view, at);
        if (!matrix) {
            // One that has only an appearance has it soon after its ids.
            const own = lookIdAt(segment, view, at + BARE_LOOK)?.id;
            if (own) places.set(ids.join(), { matrix: null, ...places.get(ids.join()), look: own });
            continue;
        }
        // The ids come once more, wider apart, then the appearance the
        // component has there, if it was given one.
        let look = null;
        for (let k = at + 128 + 26 * count; k < at + 240 + 26 * count && k + 76 < segment.length && !look; k++) {
            if (view.getUint32(k, true) < 36 || segment[k + 1] > 15 || segment[k + 5] || segment[k + 7]) continue;
            look = utf16.decode(segment.subarray(k + 4, k + 76)).match(LOOK)?.[0] || null;
        }
        places.set(ids.join(), { matrix, look: look || places.get(ids.join())?.look || null });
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
// a face's appearance by its material's id. What it places of other files, which
// `guids` are for, is in the list's `links`.
export async function drawExact(segment, entries, appearanceOf, guids = []) {
    const design = readComponents(segment);
    if (!design) return null;
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    const { components, rootComponent } = design;
    const occurrences = readOccurrences(segment, components, rootComponent);
    for (const [id, link] of readLinks(segment, guids)) occurrences.set(id, link);
    const places = readPlaces(segment, view);
    const moves = readMoves(segment, view, occurrences);
    const sections = [...components.values()].map((component) => component.section).filter((at) => at >= 0).sort((a, b) => a - b);
    const inside = new Map();
    const files = new Map();
    const bulbs = readBulbs(segment, view);
    const off = readOff(segment, view, occurrences);
    const bodiesIn = new Map();
    const shapesById = readShapes(segment, view);
    const named = new Map([...shapesById.values()].map((shape) => [shape.name, shape]));
    const whole = [...named.keys()].filter((name) => name.endsWith('.smbh'));
    const listed = new Set([...shapesById.values()].flatMap((shape) => shape.bodies));
    // Where the bodies' own records are.
    const tags = new Map();
    for (const i of tagsIn(segment)) {
        if (i + 80 > segment.length) break;
        const id = view.getUint32(i + ID, true);
        if (listed.has(id) && !tags.has(id)) tags.set(id, i);
    }
    for (const component of components.values()) {
        if (component.section < 0) continue;
        const next = sections.find((at) => at > component.section) ?? segment.length;
        const end = Math.min(next, component.section + REACH);
        const far = Math.min(next, component.section + FAR);
        inside.set(component.id, listOf(segment, view, component.section, end, occurrences));
        bodiesIn.set(component.id, listOf(segment, view, component.section, far, bulbs.bodies));
        component.name = givenName(view, component.section + 100, end) || component.name;
        // Its record names its B-rep file, by the id of what does. One that
        // doesn't, and is all there is, has the only one there is. (A .smb file
        // is what some feature brought in, where there are .smbh ones.)
        let shape = named.get(component.brep);
        for (let at = component.section + LISTED; at + 8 <= far && !shape; at++) {
            if (segment[at - 1] === 1 && !view.getUint32(at + 4, true)) shape = shapesById.get(view.getUint32(at, true));
            if (shape && whole.length && !shape.name.endsWith('.smbh')) shape = null;
        }
        if (!shape && components.size === 1 && whole.length === 1) shape = named.get(whole[0]);
        const entry = shape && entryEnding(entries, shape.name);
        if (entry) files.set(component.id, { entry, shape });
    }
    findBodies([...files.values()], [...shapesById.values()]);
    if ((!files.size && !guids.length) || [...files.values()].reduce((sum, { entry }) => sum + entry.size, 0) > LIMIT) return null;
    // The biggest first, a few at once.
    const shapes = new Map();
    const waiting = [...files].sort(([, a], [, b]) => b.entry.size - a.entry.size);
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        for (let next; (next = waiting.shift());) {
            const [id, { entry }] = next;
            try {
                const bodies = await meshBrep(await unzipEntry(entry));
                shapes.set(id, bodies.map((body, k) => body && { ...body, k }));
            } catch { /* the rest are still worth drawing */ }
        }
    }));
    // What the design says of each. A B-rep file still has bodies that have
    // gone to another component since, or gone altogether, which the
    // component no longer lists.
    const records = readBodies(segment, [...files.values()].flatMap(({ shape }) => shape.bodies));
    for (const [id, bodies] of shapes) {
        const { keys, bodies: ids } = files.get(id).shape;
        // By number, or in order where the file has none of those numbers.
        const numbered = bodies.some((body) => keys.has(body?.key));
        const now = new Set(bodiesIn.get(id));
        const known = ids.some((body) => now.has(body));
        shapes.set(id, bodies.flatMap((body) => {
            const its = numbered ? keys.get(body?.key) : ids[body?.k];
            if (!body?.triangles.length || (known && !now.has(its))) return [];
            const at = tags.get(its);
            return [{ ...body, record: records.get(its), hidden: bulbs.hidden.get(its) || false, look: at === undefined ? null : bodyLook(segment, view, at + ID)?.id ?? null }];
        }));
    }
    // The last file read is kept, as its other bodies are likely to be next.
    let last = {};
    const readShape = async (entry, k) => {
        if (last.entry !== entry) last = { entry, bytes: unzipEntry(entry) };
        return readBrepShape(await last.bytes, k);
    };
    const list = Object.assign([], { links: [] });
    // What a component has, put where it is. One that is in many places has
    // them made once, where the component itself has them, and copied to each.
    const made = new Map();
    const bodiesOf = (id, matrix, look) => {
        if (!made.has(id)) {
            made.set(id, (shapes.get(id) || []).map((brep) => {
                const { record = {}, hidden } = brep;
                return {
                    name: record.name || `Body${record.number ?? brep.k + 1}`, triangles: brep.triangles, normals: brep.normals,
                    edges: brep.edges, edgeStarts: brep.edgeStarts, faceStarts: brep.faceStarts,
                    faceSurfaces: brep.surfaces, fromBrep: true, area: surfaceArea(brep.triangles),
                    ...(hidden ? { hidden } : {}),
                    appearance: record.appearance || brep.look, faceAppearances: Array.from(brep.faceStarts, (_, f) => appearanceOf(brep.faceMaterials?.[f])),
                };
            }));
        }
        return made.get(id).map((body) => {
            const copy = copyBody(body, matrix);
            if (look) copy.appearance = look;
            return copy;
        });
    };
    const add = (id, matrix, was, look, parent, path, isOff = false) => {
        const component = components.get(id);
        const here = list.length;
        list.push({
            name: parent === null && id === rootComponent ? null : component.name, component, matrix, parent, sketches: [], planes: [], ...(isOff ? { off: true } : {}),
            // Its bodies' exact shapes, by their place in the list, put where
            // `placed` says.
            exact: async (at, placed) => {
                const { k } = shapes.get(id)[at];
                const numbers = await readShape(files.get(id).entry, k);
                return numbers && kernelShape(numbers, placed);
            },
            bodies: bodiesOf(id, matrix, look),
        });
        if (path.length > 32) return;
        for (const occurrence of inside.get(id) || []) {
            const { component: child, matrix: own, guid, at } = occurrences.get(occurrence);
            const along = [...path, occurrence];
            // (One put in later can leave out the outer occurrences it is in.)
            let placed = null;
            for (let from = 0; from < along.length && !placed; from++) {
                const outer = along.slice(from).sort((a, b) => a - b);
                placed = places.get(guid ? `link ${outer.join()}` : [...outer, child].sort((a, b) => a - b).join());
            }
            const within = (outer) => (outer && own ? multiply(outer, own) : own || outer);
            // As it was put in, and where it has been moved to since: with
            // what it is in, and then by itself.
            const put = within(was);
            const since = within(matrix);
            const moved = (moves.get(occurrence) || []).find(([first]) => near(first, put || STILL) || near(first, since || STILL));
            const now = placed?.matrix || moved?.[1] || since;
            if (guid) list.links.push({ id: occurrence, at, matrix: now, parent: here, look: placed?.look || null, off: off.get(occurrence) || false });
            else add(child, now, put, placed?.look || null, id === rootComponent ? null : here, along, off.get(occurrence));
        }
    };
    add(rootComponent, null, null, null, null, []);
    return list.links.length || list.some((component) => component.bodies.length) ? list : null;
}

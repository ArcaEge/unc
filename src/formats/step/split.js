// Divides a STEP file so that several OpenCascades can mesh it side by side.
//
// Nearly all of a big file is its shapes: the shells of its solids, each with
// thousands of records for its faces, edges, curves and points. What says how
// the shapes are put together (products, placements, names, colours, units) is
// small, and hard to follow just as OpenCascade does. So it isn't followed
// here. OpenCascade is given it all, with a tiny stand-in for each shape: a
// triangle whose size says which it is. What comes out is the design's tree,
// and for each shape its name, its colour and where its stand-in ended up. The
// shapes themselves are written to files of their own, some to each, and are
// meshed once however many times the design holds them.
//
// One solid can be most of a file, so a large one is divided too, by its
// faces. How a face is meshed goes by its edges, and how those are divided goes
// by the faces on both sides of each, so every part also gets the curved faces
// around its own, to be thrown away once meshed. Its faces are coloured by
// number, so that each is known again.

import { boundsOf } from './bounds.js';
import { readGraph, textOf, valuesOf, without } from './graph.js';
import { cracksIn, facesIn, joined } from './join.js';
import { MOST_FACES, numbered } from './numbers.js';
import { guessPlaces } from './places.js';
import { facesBeside, overlapping, ringsAround, shareOut } from './share.js';
import { standIn } from './stand-in.js';

const SOLIDS = new Set(['MANIFOLD_SOLID_BREP', 'FACETED_BREP', 'BREP_WITH_VOIDS']);
const SHELLS = new Set(['CLOSED_SHELL', 'OPEN_SHELL']);
// Kinds of record that make up a shell, and which nothing outside it can do
// with a part of. Curves, points and placements aren't among them: they are
// small, and may be shared with something else.
const TOPOLOGY = /(^| )((\w+_)?(FACE|BOUND|LOOP|SHELL|EDGE)|FACE_SURFACE|EDGE_CURVE|SUBEDGE|SUBFACE|VERTEX(_POINT)?)( |$)/;
const STYLED = /(^| )\w*STYLED_ITEM( |$)/;
// What holds styled items in the order OpenCascade reads them.
const STYLE_LISTS = new Set(['MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION', 'DRAUGHTING_MODEL']);

// A piece describes about this many bytes of shapes at most, unless one shape
// is larger and can't be divided. Small pieces keep the workers' memory low and
// the progress smooth, but each takes OpenCascade a moment to get ready for.
const MOST_IN_PIECE = 2 ** 20;
const LEAST_IN_PIECE = 2 ** 18;
const LEAST_TO_DIVIDE = 2 ** 20;
// A shape described by more than this is divided even where that takes no
// less time, for the memory that it would take in one.
const MOST_IN_ONE = 10 * 2 ** 20;
// How often the faces between an item's parts are done over.
const MOST_TRIES = 2;

// How much work it is to mesh faces described by so many bytes, in bytes: the
// time goes by those, and looking up each face's colour among all the others
// by the square of their number. There is a little to do for each shape too.
const workOf = (size, faces) => 30000 + size + 0.85 * faces ** 2;

// About how long OpenCascade takes to look up one shape among one part, in
// milliseconds, and how long that has to take altogether to be shared out.
const LOOKUP = 0.006;
const WORTH_SHARING = 1500;
// How long it takes to mesh a byte of work (workOf), in milliseconds.
const PACE = 0.001;

const encoder = new TextEncoder();

// Bytes in the making.
function writer(size = 1 << 16) {
    let bytes = new Uint8Array(size);
    let at = 0;
    const room = (more) => {
        if (at + more <= bytes.length) return;
        const larger = new Uint8Array(Math.max(at + more, bytes.length * 2));
        larger.set(bytes.subarray(0, at));
        bytes = larger;
    };
    return {
        text(value) {
            const made = encoder.encode(value);
            room(made.length);
            bytes.set(made, at);
            at += made.length;
        },
        // A record as the file has it, without its spaces and comments: each
        // byte takes OpenCascade's bindings a tenth of a microsecond.
        record(graph, k) {
            const { bytes: from, starts, ends } = graph;
            const end = ends[k];
            const id = String(graph.ids[k]);
            room(end - starts[k] + id.length + 4);
            bytes[at++] = 35;
            for (let i = 0; i < id.length; i++) bytes[at++] = id.charCodeAt(i);
            bytes[at++] = 61;
            for (let i = starts[k]; i < end; i++) {
                const c = from[i];
                if (c <= 32) continue;
                if (c === 47 && from[i + 1] === 42) {
                    i += 2;
                    while (i < end && !(from[i] === 42 && from[i + 1] === 47)) i++;
                    i++;
                    continue;
                }
                bytes[at++] = c;
                if (c === 39 || c === 34) {
                    do { i++; bytes[at++] = from[i]; } while (i < end - 1 && from[i] !== c);
                }
            }
            bytes[at++] = 59;
            bytes[at++] = 10;
        },
        raw(value) { room(value.length); bytes.set(value, at); at += value.length; },
        done: () => bytes.slice(0, at),
    };
}

// Which items go together in a piece: large ones by themselves, small ones
// with others until there is enough, the largest pieces first so that none is
// left to wait for at the end.
export function pack(list, weightOf, most) {
    const pieces = [];
    let last = null;
    for (const item of [...list].sort((a, b) => weightOf(b) - weightOf(a))) {
        const weight = weightOf(item);
        if (!last || last.weight + weight > most) { last = { items: [], weight: 0 }; pieces.push(last); }
        last.items.push(item);
        last.weight += weight;
    }
    return pieces;
}

// The size that each item's fineness goes by, [item, size]: that of the root it
// is in, or the smallest where it is in several.
export function sizesOf(places, sizes) {
    const out = new Map();
    for (const { item, root } of places) out.set(item, Math.min(out.get(item) ?? Infinity, sizes[root]));
    return [...out];
}

// Reads a STEP file (its bytes) and gives what it takes to mesh it in parts,
// or null where it isn't laid out as expected or has nothing to divide.
//
// - `items`: the shapes, each { weight, faces }, `weight` being how
//   much work it is
// - `shells`: whether what comes out named SHELL has no name of its own
// - `outlines(workers)`: { files, order, sets }, the file with stand-ins for
//   them (stand-in.js reads where they ended up), or several with some in each
// - `sizes(places, roots, boxes)`: how big each of the design's roots is, as
//   OpenCascade measures it, `boxes` being around what isn't among the items
// - `guess()`: the size that goes for each item, [item, size], by where the
//   file's own tree puts them, or null
// - `plan(list, workers)`: how to divide the items in `list`, each
//   { item, deflection }, over so many workers: pieces, each
//   { units, weight, deflection }, `units` being [item, part] or [item] for
//   the whole of it
// - `write(units)`: a file of these, and `styles`, the colour of each face
//   (by its place in its shell) that has its own, for the items in parts
// - `take(item, part, meshes)`: keeps what became of a part, or null where
//   nothing did. Gives { mesh } once the item is whole, { more } for another
//   part of it that is needed, { whole } where it has to be meshed in one
//   after all, and else {}.
export function splitStep(bytes, progress = () => {}) {
    const graph = readGraph(bytes, (share) => progress(share * 0.7));
    if (!graph) return null;
    const { count, kinds, names, refs, refsFrom, ids, indexOf } = graph;
    const kindOf = (k) => names[kinds[k]];
    const kindsWhere = (test) => Uint8Array.from(names, (name) => (test(name) ? 1 : 0));
    const isTopology = kindsWhere((name) => TOPOLOGY.test(name));
    const refsOf = (k) => refs.subarray(refsFrom[k], refsFrom[k + 1]);

    // Where a representation shares edges between its shapes, they can't be
    // told apart: those stay whole.
    const kept = new Uint8Array(count);
    const contexts = new Map();
    const isRepresentation = kindsWhere((name) => /(^| )\w*REPRESENTATION( |$)/.test(name));
    const isJoined = kindsWhere((name) => /NON_MANIFOLD/.test(name));
    const isShape = kindsWhere((name) => SOLIDS.has(name) || name === 'SHELL_BASED_SURFACE_MODEL');
    const isModel = kindsWhere((name) => /(^| )(\w*(_MODEL|BREP|_SOLID|FACE_SET|SHELL)|GEOMETRIC_(\w+_)?SET)( |$)/.test(name) && !SHELLS.has(name) && !/TESSELLATED/.test(name));
    const isStyled = kindsWhere((name) => STYLED.test(name));
    const isStyleList = kindsWhere((name) => STYLE_LISTS.has(name));
    // What the file checks its shapes by, and the layers they are on: nothing
    // is made of either, but OpenCascade takes its time over them.
    const isIdle = kindsWhere((name) => name === 'PROPERTY_DEFINITION_REPRESENTATION' || name === 'PRESENTATION_LAYER_ASSIGNMENT');
    const shapes = [];
    const styles = [];
    const styleLists = [];
    for (let k = 0; k < count; k++) {
        const kind = kinds[k];
        if (isShape[kind]) shapes.push(k);
        else if (isStyled[kind]) styles.push(k);
        else if (isStyleList[kind]) styleLists.push(k);
        else if (isRepresentation[kind] && refsFrom[k + 1] - refsFrom[k] > 1) {
            const own = refsOf(k);
            const context = own[own.length - 1];
            for (const item of own) {
                if (item < 0 || !isShape[kinds[item]]) continue;
                if (isJoined[kind]) kept[item] = 1;
                if (!contexts.has(item) && context >= 0 && /CONTEXT/.test(names[kinds[context]])) contexts.set(item, context);
            }
        }
    }

    // The items: one for each solid, and one for each shell that is in none.
    // { shape, shell, context, solid, weight, faces }
    const items = [];
    const itemOf = new Map();
    const addItem = (shape, shell) => {
        if (shell === undefined || shell < 0 || !SHELLS.has(kindOf(shell)) || itemOf.has(shell)) return false;
        itemOf.set(shell, items.length);
        items.push({ shape, shell, context: contexts.get(shape), solid: kindOf(shape) !== 'SHELL_BASED_SURFACE_MODEL', weight: 0, faces: 0, records: 0 });
        return true;
    };
    for (const k of shapes) {
        const context = contexts.get(k);
        if (kept[k] || context === undefined) continue;
        const own = refsOf(k);
        const before = items.length;
        const all = kindOf(k) === 'SHELL_BASED_SURFACE_MODEL' ? [...own].every((shell) => addItem(k, shell)) : addItem(k, own[0]);
        if (!all || !own.length) {
            // Not as expected: the whole of it stays as it is.
            for (const { shell } of items.splice(before)) itemOf.delete(shell);
            kept[k] = 1;
        }
    }
    if (!items.length) return null;

    // Marks what each item reaches. `owner` is the first item to reach a
    // record; what several share is written for each.
    const owner = new Int32Array(count).fill(-1);
    const stamp = new Uint32Array(count);
    let stamps = 0;
    let stack = new Int32Array(1 << 12);
    // Calls visit(record) for all that `from` reaches, itself included, but
    // for what `visit` gives false for. What has been stamped isn't visited.
    const reach = (from, visit) => {
        let top = 0;
        const push = (k) => {
            if (k < 0 || stamp[k] === stamps) return;
            stamp[k] = stamps;
            if (visit(k) === false) return;
            if (top === stack.length) { const larger = new Int32Array(top * 2); larger.set(stack); stack = larger; }
            stack[top++] = k;
        };
        for (const k of from) push(k);
        while (top) {
            const k = stack[--top];
            for (let r = refsFrom[k]; r < refsFrom[k + 1]; r++) push(refs[r]);
        }
    };
    const isFace = kindsWhere((name) => /(^| )((\w+_)?FACE|FACE_SURFACE)( |$)/.test(name));
    // What an item is made of: its shell, and the shells of its voids.
    const partsOf = ({ shape, shell }) => (kindOf(shape) === 'BREP_WITH_VOIDS' ? refsOf(shape) : [shell]);
    items.forEach((item, i) => {
        stamps++;
        reach(partsOf(item), (k) => {
            if (owner[k] < 0) owner[k] = i;
            item.weight += graph.ends[k] - graph.starts[k];
            item.records++;
            if (isFace[kinds[k]]) item.faces++;
        });
        item.size = item.weight;
        item.weight = workOf(item.size, item.faces);
        if (i % 64 === 0) progress(0.7 + 0.2 * (i / items.length));
    });

    // The styled items in the order that OpenCascade reads them, since the
    // last to colour something wins. One that overrides another only counts
    // where a list holds it.
    const ranked = new Set();
    const listed = new Map(styleLists.map((k) => [k, refsOf(k)]));
    for (const k of [...styles, ...styleLists].sort((a, b) => a - b)) {
        if (listed.has(k)) for (const one of listed.get(k)) { if (one >= 0 && isStyled[kinds[one]]) ranked.add(one); }
        else if (kindOf(k) === 'STYLED_ITEM') ranked.add(k);
    }
    // The styles on parts of an item, and the parts they are on.
    const styleOf = new Map();
    const styledParts = new Uint8Array(count);
    // Styles whose part is left out of the outline.
    const elsewhere = new Map();
    const faceOf = [];
    for (const k of ranked) {
        const values = valuesOf(textOf(graph, k));
        const on = indexOf(values[2]?.ref ?? -1);
        if (on === undefined || on < 0 || owner[on] < 0 || itemOf.has(on)) continue;
        elsewhere.set(k, on);
        if (!styleOf.has(on)) styleOf.set(on, []);
        styleOf.get(on).push({ k, styles: values[1] });
        styledParts[on] = 1;
        if (isFace[kinds[on]]) faceOf[owner[on]] ??= on;
    }
    const order = new Map([...ranked].map((k, i) => [k, i]));
    // Shells that the file says something of.
    const told = new Set([...ranked].flatMap((k) => [...refsOf(k)]).filter((k) => itemOf.has(k)));

    // Programs often write a part out again for each of its copies. `same`
    // gives the first of the items that say just the same as this one, which
    // stands for all of them.
    const same = items.map((_, i) => i);
    {
        const peers = new Map();
        items.forEach((item, i) => {
            // The shells of one shape stay together.
            if (!item.solid && refsOf(item.shape).length > 1) return;
            const key = `${item.records} ${item.faces} ${kindOf(item.shape)}`;
            if (!peers.has(key)) peers.set(key, []);
            peers.get(key).push(i);
        });
        const place = new Int32Array(count);
        const first = new Map();
        // A name for all that an item says, whatever its records' numbers.
        const printOf = (item) => {
            const queue = [];
            let [a, b] = [0x811c9dc5, 0x9e3779b9];
            const mix = (word) => { a = Math.imul(a ^ word, 0x9e3779b1); a ^= a >>> 15; b = Math.imul(((b << 13) | (b >>> 19)) + word, 0xc2b2ae3d); b ^= b >>> 13; };
            const meet = (k) => { if (k >= 0 && stamp[k] !== stamps) { stamp[k] = stamps; place[k] = queue.length; queue.push(k); } mix(k < 0 ? -1 : place[k]); };
            stamps++;
            for (const k of partsOf(item)) meet(k);
            meet(item.context);
            for (let n = 0; n < queue.length; n++) {
                const k = queue[n];
                let ref = refsFrom[k];
                let quoted = false;
                for (let at = graph.starts[k]; at < graph.ends[k]; at++) {
                    const c = bytes[at];
                    if (c === 39) quoted = !quoted;
                    if (quoted || (c > 32 && c !== 35)) { mix(c); continue; }
                    if (c !== 35) continue;
                    while (bytes[at + 1] >= 48 && bytes[at + 1] <= 57) at++;
                    meet(refs[ref++]);
                }
                if (styledParts[k]) for (const one of styleOf.get(k)) for (const ref of refsOf(one.k)) if (ref !== k) mix(ref);
            }
            return `${kindOf(item.shape)} ${queue.length} ${a >>> 0} ${b >>> 0}`;
        };
        for (const own of peers.values()) {
            if (own.length < 2) continue;
            for (const i of own) {
                const print = printOf(items[i]);
                if (first.has(print)) same[i] = first.get(print); else first.set(print, i);
            }
        }
    }

    // ---------- the outline ----------

    let next = graph.largest;
    const fresh = () => ++next;

    // What is written in place of the file's records, by record, and what is
    // left out, for all outlines alike.
    let plain = null;
    function outlined() {
        if (plain) return plain;
        const written = new Map();
        const standing = new Set();
        items.forEach((item, i) => {
            if (faceOf[i] !== undefined) standing.add(faceOf[i]);
            written.set(item.shell, null);
            written.set(item.shape, null);
        });

        // What is left out: the shells' insides, and then all that can't do
        // without something left out.
        const gone = new Uint8Array(count);
        for (let k = 0; k < count; k++) if (owner[k] >= 0 && !written.has(k) && !standing.has(k)) gone[k] = 1;
        for (const [k, on] of elsewhere) {
            if (standing.has(on)) continue;
            // A colour that goes by where a part is used isn't about its
            // faces, and only has to be on something.
            const byContext = valuesOf(textOf(graph, k))[1]?.some?.((one) => one?.ref && names[kinds[indexOf(one.ref)]] === 'PRESENTATION_STYLE_BY_CONTEXT');
            if (byContext) written.set(k, textOf(graph, k).replace(new RegExp(`#${ids[on]}(?!\\d)`), `#${ids[items[owner[on]].shape]}`));
            else gone[k] = 1;
        }
        for (let k = 0; k < count; k++) if (isIdle[kinds[k]]) gone[k] = 1;
        const missing = (k) => gone[k] === 1;
        // What is outside, isn't written over, and refers to something gone.
        // Small things that something outside refers to come back.
        const lacking = () => {
            const found = [];
            for (let k = 0; k < count; k++) {
                if (gone[k] || owner[k] >= 0 || written.has(k)) continue;
                let lacks = false;
                for (let r = refsFrom[k]; r < refsFrom[k + 1]; r++) {
                    const ref = refs[r];
                    if (ref < 0 || !gone[ref]) continue;
                    if (owner[ref] < 0 || isTopology[kinds[ref]]) { lacks = true; continue; }
                    stamps++;
                    reach([ref], (one) => { if (isTopology[kinds[one]] || !gone[one]) return false; gone[one] = 0; });
                }
                if (!lacks) continue;
                // A shape that isn't among the items has some of an item's
                // faces: that is left to OpenCascade.
                if (isModel[kinds[k]]) throw new Error('its shapes share faces');
                found.push(k);
            }
            return found;
        };
        let shorter;
        for (let again = true; again;) {
            again = false;
            shorter = lacking();
            for (const k of shorter) if (without(graph, k, missing) === null) { gone[k] = 1; again = true; }
        }
        for (const k of shorter) written.set(k, without(graph, k, missing));
        const out = writer(1 << 20);
        for (let k = 0; k < count; k++) {
            if (gone[k] || standing.has(k) || (written.has(k) && written.get(k) === null)) continue;
            if (written.has(k)) out.text(`#${ids[k]}=${written.get(k)};\n`); else out.record(graph, k);
        }
        plain = out.done();
        return plain;
    }

    // An outline with stand-ins for the shapes of which `has(item)` is true.
    // The others are lines, which count for nothing, but keep the tree as it is.
    function outline(has) {
        const rest = outlined();
        next = graph.largest;
        const out = writer(rest.length + items.length * 1500 + 5000);
        out.raw(graph.header);
        out.text('ENDSEC;\nDATA;\n');
        const [from, to, line] = [fresh(), fresh(), fresh()];
        out.text(`#${from}=CARTESIAN_POINT('',(0.,0.,0.));\n#${to}=CARTESIAN_POINT('',(1.,0.,0.));\n#${line}=POLYLINE('',(#${from},#${to}));\n`);
        const shellsOf = new Map();
        items.forEach((item, i) => {
            const styled = faceOf[i];
            if (!shellsOf.has(item.shape)) shellsOf.set(item.shape, []);
            if (has(same[i])) shellsOf.get(item.shape).push(item.shell);
            // A face that the file says something of is there all the same.
            else if (styled === undefined && !told.has(item.shell)) return;
            const { records, face } = standIn(same[i], fresh, styled === undefined ? fresh() : ids[styled]);
            // A shell of its own is quicker than a solid, and does the same.
            out.text(`${records.join('\n')}\n#${ids[item.shell]}=OPEN_SHELL('',(#${face}));\n`);
        });
        const drawn = [...shellsOf].map(([shape, own]) => `#${ids[shape]}=${own.length ? `SHELL_BASED_SURFACE_MODEL('',(${own.map((k) => `#${ids[k]}`).join(',')}))` : `GEOMETRIC_CURVE_SET('',(#${line}))`};`);
        out.text(drawn.join('\n'));
        out.text('\n');
        out.raw(rest);
        out.text('ENDSEC;\nEND-ISO-10303-21;\n');
        return out.done();
    }

    // Where the shapes seem to be, by the file's own tree, in its order.
    let guessed;
    function guess() {
        if (guessed === undefined) {
            const itemsOf = new Map();
            items.forEach(({ shape }, i) => itemsOf.set(shape, [...(itemsOf.get(shape) || []), same[i]]));
            guessed = guessPlaces(graph, (k) => itemsOf.get(k) || []);
        }
        return guessed;
    }

    // OpenCascade looks up each placed shape's name and colour among all the
    // assembly's parts, so a big assembly's outline takes long, and is quicker
    // done as several, each with some of the shapes. `order` is the order that
    // the shapes should come in, to put the outlines together by, and `sets`
    // which each outline has.
    function outlines(workers) {
        const places = guess()?.places || [];
        const uses = names.indexOf('NEXT_ASSEMBLY_USAGE_OCCURRENCE');
        const parts = uses < 0 ? 0 : kinds.reduce((sum, kind) => sum + (kind === uses ? 1 : 0), 0);
        const time = places.length * parts * LOOKUP;
        const drawn = [...new Set(places.map(({ item }) => item))].reduce((sum, item) => sum + items[item].weight, 0) * PACE;
        // Several take more work in all, which only pays where the outline
        // would be waited for.
        const many = time > Math.max(WORTH_SHARING, (0.7 * drawn) / workers) && workers > 1 && kept.every((one) => !one) ? workers : 1;
        const order = places.map(({ item }) => item);
        const sets = many > 1 ? overlapping(order, (item) => items[item].shape, many) : [];
        return sets.length > 1 ? { files: sets.map((set) => outline((item) => set.has(items[item].shape))), order, sets: sets.map((set) => [...new Set(order)].filter((item) => set.has(items[item].shape))) } : { files: [outline(() => true)] };
    }

    // ---------- the pieces ----------

    // The parts that an item is in, once divided: lists of its shell's faces,
    // by their place there, each { own, around }.
    const divided = new Map();

    // Every face of the item's shell, where the shell can be divided: one of
    // plain faces, each edge gone along at most once each way, and both ways
    // in a solid. OpenCascade then has nothing to turn around in it, which it
    // couldn't tell from a part.
    function facesOf({ shape, shell, solid }) {
        if (kindOf(shape) === 'BREP_WITH_VOIDS' || kindOf(shape) === 'FACETED_BREP') return null;
        const faces = [...refsOf(shell)];
        const uses = new Map();
        const edgesOf = [];
        for (const face of faces) {
            if (face < 0 || kindOf(face) !== 'ADVANCED_FACE') return null;
            const own = refsOf(face);
            const edges = [];
            for (const bound of own.subarray(0, own.length - 1)) {
                if (bound < 0 || own.at(-1) < 0 || !/^FACE(_OUTER)?_BOUND$/.test(kindOf(bound))) return null;
                const loop = refsOf(bound)[0];
                if (loop === undefined || loop < 0) return null;
                if (kindOf(loop) === 'VERTEX_LOOP') continue;
                if (kindOf(loop) !== 'EDGE_LOOP') return null;
                const bent = endsFalse(bound);
                for (const oriented of refsOf(loop)) {
                    if (oriented < 0 || kindOf(oriented) !== 'ORIENTED_EDGE') return null;
                    const own = refsOf(oriented);
                    const edge = own[own.length - 1];
                    if (edge === undefined || edge < 0) return null;
                    const way = bent === endsFalse(oriented) ? 1 : 2;
                    const used = uses.get(edge) || 0;
                    if (used & way) return null;
                    uses.set(edge, used | way);
                    edges.push(edge);
                }
            }
            edgesOf.push(edges);
        }
        if (solid) for (const used of uses.values()) if (used !== 3) return null;
        return { faces, edgesOf };
    }
    // Whether the last thing that the record says is .F.
    function endsFalse(k) {
        let at = graph.ends[k] - 1;
        while (at > graph.starts[k] && bytes[at] !== 46) at--;
        return bytes[at - 1] === 70;
    }

    // Divides an item into parts, where that is quicker by so many workers or
    // needed for its size, `others` being all that is to be done besides it.
    // Gives its parts, or null.
    function divide(i, workers, others) {
        const { weight, size } = items[i];
        const shell = facesOf(items[i]);
        if (!shell || shell.faces.length > MOST_FACES) return null;
        const weights = shell.faces.map((face) => {
            let own = 0;
            stamps++;
            reach([face], (k) => { own += graph.ends[k] - graph.starts[k]; });
            return own;
        });
        // How OpenCascade divides an edge doesn't go by the flat faces beside it.
        const flat = shell.faces.map((face) => kindOf(refsOf(face).at(-1)) === 'PLANE');
        const next = facesBeside(shell.edgesOf);
        let best = null;
        let least = size > MOST_IN_ONE ? Infinity : 0.85 * Math.max(weight, (others + weight) / workers);
        for (const many of new Set([2, workers, 2 * workers, 4 * workers, 8 * workers, Math.ceil(size / MOST_IN_PIECE)])) {
            if (many < 2) continue;
            const parts = shareOut(weights, next, size / many, flat);
            if (parts.length < 2) continue;
            for (const part of parts) part.weight = workOf(part.weight, part.own.length + part.around.length);
            const time = Math.max(...parts.map((part) => part.weight), (others + parts.reduce((sum, part) => sum + part.weight, 0)) / workers);
            if (time < least) { least = time; best = parts; }
        }
        if (best) divided.set(i, { parts: best, next, left: best.length, faces: Array(shell.faces.length).fill(null), tries: 0 });
        return best;
    }

    function take(i, part, meshes) {
        const state = divided.get(i);
        if (state.over) return {};
        const { parts, faces } = state;
        const giveUp = () => { state.over = true; state.faces = null; return { whole: true }; };
        if (!meshes) return giveUp();
        for (const [face, made] of facesIn(meshes)) faces[face] = { ...made, part };
        if (--state.left) return {};
        if (faces.includes(null)) return giveUp();
        const mesh = joined(faces, items[i].solid);
        // Where an edge between two parts was divided otherwise in each, the
        // faces beside it are meshed again, together and with more around
        // them.
        const cracks = items[i].solid ? cracksIn(mesh, faces) : [];
        if (!cracks.length) { state.over = true; state.faces = null; return { mesh }; }
        if (++state.tries > MOST_TRIES) return giveUp();
        parts.push({ own: cracks, around: ringsAround(cracks, state.next, 1 + state.tries) });
        state.left = 1;
        return { more: parts.length - 1 };
    }

    function plan(list, workers) {
        divided.clear();
        const all = list.reduce((sum, { item }) => sum + items[item].weight, 0);
        const most = Math.max(LEAST_IN_PIECE, Math.min(MOST_IN_PIECE, all / (workers * 8)));
        const large = Math.max(LEAST_TO_DIVIDE, all / (workers * 2));
        const alike = new Map();
        const pieces = [];
        for (const { item, deflection } of list) {
            const { weight, size } = items[item];
            const parts = weight > large || size > MOST_IN_ONE ? divide(item, workers, all - weight) : null;
            if (parts) {
                parts.forEach((part, n) => pieces.push({ units: [[item, n]], weight: part.weight, deflection }));
                continue;
            }
            if (!alike.has(deflection)) alike.set(deflection, []);
            alike.get(deflection).push(item);
        }
        for (const [deflection, own] of alike) for (const piece of pack(own, (item) => items[item].weight, most)) pieces.push({ units: piece.items.map((item) => [item]), weight: piece.weight, deflection });
        return pieces.sort((a, b) => b.weight - a.weight);
    }

    // A file with a product for each of `units`, named after its item, and
    // one for each colour of the faces of items that are in parts. Each also
    // has a triangle, which says how long a unit is, and by its place whether
    // the item came out as a solid: OpenCascade lists those before shells.
    function write(units) {
        const out = writer(1 << 20);
        out.raw(graph.header);
        out.text('ENDSEC;\nDATA;\n');
        next = graph.largest;
        const all = [];
        stamps++;
        const visit = (k) => { all.push(k); };
        const tail = [];
        const [app, design] = [fresh(), fresh()];
        tail.push(`#${app}=APPLICATION_CONTEXT('automotive_design');`, `#${design}=PRODUCT_DEFINITION_CONTEXT('part definition',#${app},'design');`);
        const context = fresh();
        tail.push(`#${context}=PRODUCT_CONTEXT('',#${app},'mechanical');`);
        const add = (text) => { const id = fresh(); tail.push(`#${id}=${text};`); return id; };
        const product = (name, shape, by, also) => {
            const of = add(`PRODUCT('${name}','${name}','',(#${context}))`);
            const definition = add(`PRODUCT_DEFINITION('design','',#${add(`PRODUCT_DEFINITION_FORMATION('','',#${of})`)},#${design})`);
            const shown = add(`SHAPE_REPRESENTATION('',(${also ? `#${also},` : ''}#${shape}),#${ids[by]})`);
            add(`SHAPE_DEFINITION_REPRESENTATION(#${add(`PRODUCT_DEFINITION_SHAPE('','',#${definition})`)},#${shown})`);
        };
        const triangle = () => {
            const { records, face } = standIn(0, fresh);
            tail.push(...records);
            return { face, shape: add(`SHELL_BASED_SURFACE_MODEL('',(#${add(`OPEN_SHELL('',(#${face}))`)}))`) };
        };
        const wanted = new Set();
        const styles = [];
        const swatches = new Map();
        const assigned = (one) => {
            const list = (Array.isArray(one.styles) ? one.styles : []).map((ref) => indexOf(ref?.ref ?? -1)).filter((k) => k >= 0);
            reach(list, visit);
            return `(${list.map((k) => `#${ids[k]}`).join(',')})`;
        };
        const inOrder = (list) => [...list].sort((a, b) => order.get(a.k) - order.get(b.k));
        for (const [i, part] of units) {
            const item = items[i];
            reach([item.context], visit);
            if (part !== undefined) {
                const faces = refsOf(item.shell);
                const { own, around } = divided.get(i).parts[part];
                // In the file's order, since the first to use an edge may shape it.
                const listed = [...own, ...around].sort((a, b) => a - b).map((n) => faces[n]);
                reach(listed, visit);
                product(`item${i} part${part}`, add(`SHELL_BASED_SURFACE_MODEL('',(#${add(`OPEN_SHELL('',(${listed.map((k) => `#${ids[k]}`).join(',')}))`)}))`), item.context, triangle().shape);
                for (const n of own) {
                    tail.push(...numbered(ids[faces[n]], n, fresh));
                    if (!styledParts[faces[n]]) continue;
                    const list = inOrder(styleOf.get(faces[n])).map(assigned);
                    const key = list.join();
                    if (!swatches.has(key)) {
                        const { face, shape } = triangle();
                        product(`style${swatches.size}`, shape, item.context);
                        for (const one of list) add(`STYLED_ITEM('',${one},#${face})`);
                        swatches.set(key, swatches.size);
                    }
                    styles.push([i, n, swatches.get(key)]);
                }
                continue;
            }
            const before = all.length;
            reach(partsOf(item), visit);
            let shape = ids[item.shape];
            if (kindOf(item.shape) === 'SHELL_BASED_SURFACE_MODEL') shape = add(`SHELL_BASED_SURFACE_MODEL('',(#${ids[item.shell]}))`);
            else all.push(item.shape);
            product(`item${i}`, shape, item.context, triangle().shape);
            for (let n = before; n < all.length; n++) if (styledParts[all[n]]) for (const one of styleOf.get(all[n])) wanted.add(one);
        }
        // The styles come after, as plain ones.
        for (const one of inOrder(wanted)) add(`STYLED_ITEM('',${assigned(one)},#${ids[elsewhere.get(one.k)]})`);
        all.sort((a, b) => a - b);
        for (const k of all) out.record(graph, k);
        out.text(tail.join('\n'));
        out.text('\nENDSEC;\nEND-ISO-10303-21;\n');
        return { bytes: out.done(), styles };
    }

    // Room for the numbers of the records added, at most: a stand-in takes
    // about thirty, and so does a numbered face with its colour.
    if (graph.largest + items.length * 100 + MOST_FACES * 100 > 0x7fffffff) return null;
    // A shape that the file doesn't name is named after its kind, and the
    // stand-ins are all shells. Not so where the file names something that.
    const products = kindsWhere((name) => name === 'PRODUCT');
    let shells = true;
    for (let k = 0; k < count && shells; k++) if (products[kinds[k]] && valuesOf(textOf(graph, k)).some((value) => value?.text === 'SHELL')) shells = false;
    const made = { shells, items: items.map(({ weight, faces }) => ({ weight, faces })), outlines, plan, write, take };
    const bounds = boundsOf(graph, reach, () => { stamps++; });
    made.sizes = (places, roots, boxes) => bounds(places.map(({ item, ...place }) => ({ ...place, parts: partsOf(items[item]), item })), roots, boxes);
    made.guess = () => guess() && sizesOf(guess().places, made.sizes(guess().places, guess().roots));
    progress(1);
    return made;
}

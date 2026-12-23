// Meshes a big STEP file in pieces, side by side, and puts them together as
// OpenCascade would have given the whole.

import { workerClient } from '../../core/worker-client.js';
import { buffersOf } from './join.js';
import { numberOf } from './numbers.js';
import { after, undone } from './places.js';
import { sizesOf, splitStep } from './split.js';
import { standsFor } from './stand-in.js';
import { turns } from './turns.js';

// What split.js gives for a file, from a worker where there are any.
async function splitterFor(bytes, signal, told) {
    if (typeof Worker !== 'undefined') {
        const client = workerClient(
            () => new Worker(new URL('./split-worker.js', import.meta.url), { type: 'module' }),
            (message) => { if (message.share) told(message.share); },
        );
        // Asked again after it was stopped, it would start another worker.
        let stopped = false;
        const ask = (...message) => (stopped ? Promise.reject(new Error('the file was closed')) : client.ask(...message));
        const stop = () => { stopped = true; client.stop(); };
        signal?.addEventListener('abort', stop, { once: true });
        try {
            const { buffer } = bytes.slice();
            const { split } = await ask({ kind: 'open', buffer }, [buffer]);
            if (!split) { stop(); return null; }
            return {
                ...split,
                outlines: (workers) => ask({ kind: 'outlines', workers }),
                sizes: async (places, roots, boxes) => (await ask({ kind: 'sizes', places, roots, boxes })).sizes,
                guess: async () => (await ask({ kind: 'guess' })).sizes,
                plan: async (list, workers) => (await ask({ kind: 'plan', list, workers })).plan,
                write: (units) => ask({ kind: 'write', units }),
                take: (item, part, meshes) => ask({ kind: 'take', item, part, meshes }, (meshes || []).flatMap(buffersOf)),
                stop,
            };
        } catch (error) {
            stop();
            signal?.throwIfAborted();
            // It ran out of memory, or can't be started: the old way is left.
            return null;
        }
    }
    const split = splitStep(bytes, told);
    let stopped = false;
    return split && {
        ...split,
        outlines: async (workers) => split.outlines(workers),
        write(units) {
            if (stopped) throw new Error('the file was closed');
            return split.write(units);
        },
        stop() { stopped = true; },
    };
}

// One outline from several, each with only some of the shapes: `sets` says
// which. `order` is the order that the shapes are expected in all together.
// Null where the outlines don't have them so.
export function inOrder(outlines, order, sets) {
    if (outlines.some((one) => !one)) return null;
    // The parts of each outline's tree, and its meshes in the tree's order.
    const flat = outlines.map((outline) => {
        const nodes = [];
        const list = [];
        const walk = (node, depth) => {
            for (const k of node.meshes || []) list.push({ mesh: outline[k], node: nodes.length });
            nodes.push({ node, depth });
            for (const child of node.children || []) walk(child, depth + 1);
        };
        walk(outline.root, 0);
        return { nodes, list, at: 0 };
    });
    const [first] = flat;
    if (flat.some(({ nodes }) => nodes.length !== first.nodes.length || nodes.some(({ depth }, k) => depth !== first.nodes[k].depth))) return null;
    const holding = new Map();
    sets.forEach((set, k) => { for (const item of set) { if (!holding.has(item)) holding.set(item, []); holding.get(item).push(flat[k]); } });
    const meshes = [];
    const within = first.nodes.map(() => []);
    let last = 0;
    for (const item of order) {
        let found = null;
        for (const one of holding.get(item) || []) {
            const here = one.list[one.at++];
            if (!here || standsFor(here.mesh.position, here.mesh.normal)?.which !== item) return null;
            if (found && found.node !== here.node) return null;
            found ||= here;
        }
        if (!found || found.node < last) return null;
        last = found.node;
        within[last].push(meshes.length);
        meshes.push(found.mesh);
    }
    if (flat.some(({ list, at }) => at !== list.length)) return null;
    // A part that nothing is drawn of in one outline may be named after what
    // is there instead.
    let n = 0;
    const build = (node) => {
        const k = n++;
        const { node: fullest } = flat.reduce((best, { nodes }) => ((nodes[k].node.meshes?.length || 0) > (best.node.meshes?.length || 0) ? nodes[k] : best), first.nodes[k]);
        return { ...fullest, meshes: within[k], children: (node.children || []).map(build) };
    };
    return Object.assign(meshes, { root: build(first.nodes[0].node) });
}

const STILL = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

// The least and greatest of each of x, y and z.
function boxOf(position) {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let k = 0; k < position.length; k++) {
        const n = k % 3;
        if (position[k] < box[n]) box[n] = position[k];
        if (position[k] > box[n + 3]) box[n + 3] = position[k];
    }
    return box;
}

// A mesh as `shape` makes it, put where `matrix` says.
function placed(shape, matrix) {
    const [a, b, c, x, d, e, f, y, g, h, i, z] = matrix;
    const still = a === 1 && e === 1 && i === 1 && !b && !c && !d && !f && !g && !h && !x && !y && !z;
    const { position, normal } = shape;
    if (still) return { ...shape, position: Float32Array.from(position), normal: normal && Float32Array.from(normal) };
    const at = new Float32Array(position.length);
    for (let k = 0; k < at.length; k += 3) {
        const [p, q, r] = [position[k], position[k + 1], position[k + 2]];
        at[k] = a * p + b * q + c * r + x;
        at[k + 1] = d * p + e * q + f * r + y;
        at[k + 2] = g * p + h * q + i * r + z;
    }
    let facing = null;
    if (normal) {
        facing = new Float32Array(normal.length);
        for (let k = 0; k < facing.length; k += 3) {
            const [p, q, r] = [normal[k], normal[k + 1], normal[k + 2]];
            const [u, v, w] = [a * p + b * q + c * r, d * p + e * q + f * r, g * p + h * q + i * r];
            const long = Math.hypot(u, v, w) || 1;
            facing[k] = u / long;
            facing[k + 1] = v / long;
            facing[k + 2] = w / long;
        }
    }
    return { ...shape, position: at, normal: facing };
}

// Meshes the file's bytes with `mesher`. Gives what its mesh() would for the
// whole, and `missing`, the shapes that couldn't be meshed, each { node, name },
// `node` being the tree's part it belongs in. Or null where the file can't be
// divided. `told(share, done, total, next, time)` is told how far it is, and
// how far it will be after about `time` milliseconds. `deflectionOf(size)` says
// how far off a design of that size its mesh may be. `early(meshes)` is given some
// of the meshes as they get ready, before the rest: the very ones the answer has.
export async function meshInPieces(bytes, mesher, { signal, told = () => {}, deflectionOf, early = null }) {
    const splitter = await splitterFor(bytes, signal, (share) => told(0.1 * share, 0, 1));
    if (!splitter) return null;
    try {
        return await meshed(splitter, mesher, { signal, told, deflectionOf, early });
    } catch {
        // Something here failed, and not OpenCascade, whose failures are seen
        // to one by one: the old way is left.
        signal?.throwIfAborted();
        return null;
    } finally {
        splitter.stop();
    }
}

async function meshed(splitter, mesher, { signal, told, deflectionOf, early }) {
    const { items } = splitter;
    const workers = Math.max(1, mesher.workers || 1);
    // The shapes' meshes, by item, and what is still to be meshed.
    let shapes = new Map();
    let queue = [];
    let deflections = new Map();
    // Takes the shapes that are finished, once it is known where they go.
    let ready = null;
    // Counts the plans, so that what comes of one that was given up is let go.
    let plan = 0;
    let all = 0;
    let done = 0;
    let total = items.length;
    const began = Date.now();
    // The bar is told where it will be once what is being meshed is done, and
    // when that should be, by how long the rest took.
    const tell = () => {
        if (!all) return;
        const left = queue.reduce((sum, piece) => sum + piece.weight, 0);
        const spent = Date.now() - began;
        const share = (weight) => 0.12 + 0.82 * Math.min(1, weight / all);
        const doing = all - left - done;
        // Once that is all done there may be a little to do over.
        if (doing > 0) told(share(done), shapes.size, total, share(all - left), done ? (spent * doing) / done : doing / 1000 / workers);
        else told(share(done), shapes.size, total, share(done) + 0.01, 5000);
    };
    const again = (item, part) => queue.unshift({ units: [part === undefined ? [item] : [item, part]], weight: 0, deflection: deflections.get(item) });
    const work = async () => {
        while (queue.length) {
            const mine = plan;
            const { units, weight, deflection } = queue.shift();
            const { bytes, styles } = await splitter.write(units);
            if (mine !== plan) continue;
            const answer = await mesher.mesh(bytes, 'step', { exact: true, small: true, deflection }).catch(() => null);
            const found = answer && sorted(answer, styles);
            signal?.throwIfAborted();
            for (const [item, part] of units) {
                if (mine !== plan) break;
                const shape = found?.get(part === undefined ? `${item}` : `${item}.${part}`);
                if (part !== undefined) {
                    // Its other parts are kept meanwhile.
                    const { mesh, more, whole } = await splitter.take(item, part, shape || null);
                    if (mine !== plan) break;
                    if (mesh) shapes.set(item, [mesh]);
                    if (more !== undefined) again(item, more);
                    if (whole) again(item);
                } else if (shape) {
                    shapes.set(item, shape);
                } else if (units.length > 1) {
                    // What a piece doesn't give is tried by itself, before it
                    // is taken to be beyond OpenCascade.
                    again(item);
                } else {
                    shapes.set(item, []);
                }
            }
            if (mine !== plan) continue;
            done += weight;
            tell();
            ready?.(units.map(([item]) => item));
        }
    };
    const working = [];
    async function start(sizes) {
        const mine = ++plan;
        [shapes, queue, all, done] = [new Map(), [], 0, 0];
        deflections = new Map(sizes.map(([item, size]) => [item, deflectionOf(size)]));
        const pieces = await splitter.plan([...deflections].map(([item, deflection]) => ({ item, deflection })), workers);
        if (mine !== plan) return;
        queue = pieces;
        all = pieces.reduce((sum, piece) => sum + piece.weight, 0);
        tell();
        // One more than there are workers, so that the next piece is written
        // when a worker wants it.
        const more = Array.from({ length: workers + 1 }, work);
        for (const one of more) one.catch(() => {});
        working.push(...more);
    }

    told(0.1, 0, total, 0.12, 2000);
    let guessed = null;
    if (items.length === 1) {
        // One shape that can't be divided is meshed as well in one go.
        guessed = await splitter.guess();
        const [piece, ...others] = guessed ? await splitter.plan(guessed.map(([item, size]) => ({ item, deflection: deflectionOf(size) })), workers) : [];
        signal?.throwIfAborted();
        if (piece && !others.length && piece.units[0].length === 1) return null;
    }
    // OpenCascade says where everything is, but in a big assembly it takes a
    // while to, so the meshing starts by where the file seems to put it.
    const draw = (bytes, options = {}) => mesher.mesh(bytes, 'step', { exact: true, small: true, ...options }).catch(() => null);
    const outlined = splitter.outlines(workers).then(async ({ files, order, sets }) => {
        if (files.length === 1) return draw(files[0]);
        const drawn = await Promise.all(files.map((file) => draw(file)));
        signal?.throwIfAborted();
        // Not in the order they should be in: then in one after all.
        return inOrder(drawn, order, sets) || splitter.outlines(1).then((one) => draw(one.files[0]));
    });
    outlined.catch(() => {});
    guessed ||= await splitter.guess();
    signal?.throwIfAborted();
    if (guessed) await start(guessed);
    let outline = await outlined;
    signal?.throwIfAborted();
    if (!outline) return null;

    const { root } = outline;
    // What each of the outline's meshes stands for. One that stands for
    // nothing is a shape that the file was left with as it is.
    const stands = outline.map((mesh) => standsFor(mesh.position, mesh.normal));
    if (stands.some((stand) => stand && stand.which >= items.length)) return null;
    const places = [];
    const boxes = [];
    const walk = (node, of) => {
        for (const k of node.meshes || []) {
            if (stands[k]) places.push({ item: stands[k].which, root: of, matrix: stands[k].matrix });
            else boxes.push({ root: of, box: boxOf(outline[k].position) });
        }
        for (const child of node.children || []) walk(child, of);
    };
    root.children.forEach(walk);
    if (!places.length) return null;
    const rootSizes = await splitter.sizes(places, root.children.length, boxes);
    const sizes = sizesOf(places, rootSizes);
    signal?.throwIfAborted();
    total = sizes.length;
    const guesses = new Map(guessed || []);
    if (sizes.every(([item, size]) => Math.abs(guesses.get(item) - size) <= size * 1e-6)) tell();
    else await start(sizes);

    // OpenCascade's own name for what has none.
    const nameOf = (name, solid) => (solid && name === 'SHELL' && splitter.shells ? 'SOLID' : name);
    // A shape where the outline's mesh `k` stands for it, made once.
    const put = new Map();
    const placedAt = (k, shape) => {
        if (!put.has(shape)) put.set(shape, new Map());
        const found = put.get(shape);
        if (!found.has(k)) {
            const { color, faceColors, name } = outline[k];
            // Where the stand-in's face lost its colour on the way, the
            // shape's faces do too.
            const lost = faceColors.every((one) => !one);
            const own = { ...shape, name: nameOf(name, shape.solid), color, faceColors: lost ? shape.faceColors.map(() => null) : shape.faceColors };
            found.set(k, placed(own, after(stands[k].matrix, undone(shape.unit))));
        }
        return found.get(k);
    };
    let showing = Promise.resolve();
    if (early) {
        const standing = new Map();
        stands.forEach((stand, k) => { if (stand) standing.set(stand.which, [...(standing.get(stand.which) || []), k]); });
        const shown = new Set();
        ready = (finished) => {
            showing = showing.then(async () => {
                const list = [];
                const turn = turns();
                for (const item of finished) {
                    if (shown.has(item) || !shapes.has(item)) continue;
                    shown.add(item);
                    for (const k of standing.get(item) || []) {
                        for (const shape of shapes.get(item)) {
                            await turn();
                            if (signal?.aborted) return;
                            list.push(placedAt(k, shape));
                        }
                    }
                }
                if (list.length) await early(list);
            // Showing some early is a help: the whole goes on without.
            }).catch(() => {});
        };
        ready([...shapes.keys()]);
    }
    if (boxes.length) {
        // Those shapes were meshed as if the outline were all there is.
        const deflection = deflectionOf(Math.min(...boxes.map((one) => rootSizes[one.root])));
        const finer = await draw((await splitter.outlines(1)).files[0], { deflection });
        signal?.throwIfAborted();
        if (finer?.length === outline.length) outline = finer;
    }
    await Promise.all(working);
    // What the last ones left to be done over.
    await work();
    signal?.throwIfAborted();
    if (![...shapes.values()].some((list) => list.length)) return null;

    // ---------- together ----------

    // Each mesh of the whole, with where it goes.
    const meshes = [];
    const missing = [];
    const build = (node) => {
        const made = { ...node, meshes: [], children: [] };
        const own = [];
        for (const k of node.meshes || []) {
            const list = stands[k] ? shapes.get(stands[k].which) : [{ ...outline[k], solid: true }];
            if (!list.length) missing.push({ node: made, name: outline[k].name });
            for (const shape of list) own.push([k, shape]);
        }
        // OpenCascade lists a part's solids before its other shells.
        for (const [k, shape] of [...own.filter(([, { solid }]) => solid), ...own.filter(([, { solid }]) => !solid)]) {
            made.meshes.push(meshes.length);
            meshes.push([k, shape]);
        }
        if (own.length === 1) made.name = nameOf(node.name, own[0][1].solid && stands[own[0][0]]);
        made.children = (node.children || []).map(build);
        return made;
    };
    // In the order that the tree has them, as OpenCascade numbers them.
    const tree = build(root);
    const out = [];
    const turn = turns();
    await showing;
    for (const [k, shape] of meshes) {
        await turn();
        out.push(stands[k] ? placedAt(k, shape) : placed(shape, STILL));
    }
    signal?.throwIfAborted();
    return Object.assign(out, { root: tree, missing });
}

// A piece's meshes by item (`12`, or `12.3` for its third part), each with
// `unit`, where the triangle beside it ended up, and `solid`. A part's faces
// have their colour by `styles`, and `numbers` for which faces of the item they
// are.
function sorted(answer, styles) {
    const found = new Map();
    const swatches = new Map();
    const parted = [];
    for (const { name, meshes } of answer.root.children) {
        const [, item, part, style] = /^(?:item(\d+)(?: part(\d+))?|style(\d+))$/.exec(name) || [];
        const own = meshes.map((k) => answer[k]).filter((mesh) => mesh.index.length);
        if (style !== undefined && own.length) swatches.set(Number(style), own[0].faceColors[0]);
        const ruler = own.findIndex((mesh) => standsFor(mesh.position, mesh.normal)?.which === 0);
        if (item === undefined || ruler < 0 || own.length < 2) continue;
        const unit = standsFor(own[ruler].position, own[ruler].normal).matrix;
        const shape = own.map((mesh, k) => ({ ...mesh, unit, solid: k < ruler })).filter((_, k) => k !== ruler);
        found.set(part === undefined ? item : `${item}.${part}`, shape);
        if (part !== undefined) parted.push([Number(item), shape]);
    }
    for (const [item, shape] of parted) {
        const styleOf = new Map(styles.filter(([of]) => of === item).map(([, face, style]) => [face, style]));
        for (const mesh of shape) {
            mesh.numbers = mesh.faceColors.map(numberOf);
            mesh.faceColors = mesh.numbers.map((face) => (styleOf.has(face) ? swatches.get(styleOf.get(face)) || null : null));
        }
    }
    return found;
}

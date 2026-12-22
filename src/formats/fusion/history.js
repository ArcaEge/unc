// The bodies as they were at each step of the timeline.

import { newestOnly, workerClient } from '../../core/worker-client.js';
import { unzipEntry } from '../../core/zip.js';
import { ready } from '../../kernels/module.js';
import { readBrepHistory } from './brep.js';
import { findUtf16 } from './bytes.js';
import { place, rotate } from './scene.js';

// A B-rep's history, read in a worker where the browser has them (a big
// one takes seconds, and each state a while): its states, and a function
// giving one state's bodies, as a promise.
const client = workerClient(() => new Worker(new URL('./history-worker.js', import.meta.url), { type: 'module' }));
async function openHistory(bytes) {
    if (client.available) {
        try {
            const key = client.key();
            const copy = bytes.slice();
            const { states } = await client.ask({ kind: 'load', key, bytes: copy.buffer }, [copy.buffer]);
            if (!states) return null;
            // One state is worked on at a time; asked for others meanwhile
            // (the timeline being dragged), only the newest waits its turn.
            return { states, state: newestOnly(async (number) => (await client.ask({ kind: 'state', key, number })).bodies) };
        } catch {
            // A browser that can't start one reads it here.
        }
    }
    await ready();
    const at = readBrepHistory(bytes);
    return at ? { states: at.states, state: async (number) => at(number) } : null;
}

// The biggest B-rep this reads its history from, unpacked.
const HISTORY_LIMIT = 96 * 1048576;

// The appearance a design's material record uses: the first appearance id
// after the record's own (lower-case) id.
const lookCache = new WeakMap();
export function lookOf(bulk, id) {
    if (!lookCache.has(bulk)) lookCache.set(bulk, new Map());
    const cache = lookCache.get(bulk);
    if (!cache.has(id)) {
        const at = findUtf16(bulk, id, 0, bulk.length);
        let found = null;
        if (at >= 0) {
            const text = new TextDecoder('utf-16le').decode(bulk.subarray(at - (at % 2 ? 1 : 0), Math.min(bulk.length, at + 480) & ~1));
            found = text.slice(36).match(/[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}/)?.[0] || null;
        }
        cache.set(id, found);
    }
    return cache.get(id);
}

// The design's bodies at each step, from the modelling kernel's own undo
// history kept with the B-rep: a function of a timeline feature's state
// number giving that step's bodies, named and coloured as the finished
// model's are, or null for a file without the history.
export async function readHistoryOf(entries, component, records, entry = null, faceColour = () => null) {
    entry ||= [...entries.entries()].find(([name]) => /Breps\.BlobParts\/[^/]+\.smbh$/.test(name))?.[1];
    if (!entry || entry.size > HISTORY_LIMIT) return null;
    const at = await openHistory(await unzipEntry(entry));
    if (!at) return null;
    const byName = new Map(component.bodies.map((body) => [body.name, body]));
    // A component's B-rep is in its own coordinates; its occurrence places
    // it, as the drawn bodies are, and a linked design's root sits where the
    // design that links it puts it.
    const m = records ? (component.reference ? component.matrix : null) : component.matrix;
    const placed = (brep) => {
        if (!m) return brep;
        const triangles = place(Float32Array.from(brep.triangles), m);
        const normals = brep.normals ? rotate(Float32Array.from(brep.normals), m) : brep.normals;
        const edges = brep.edges ? place(Float32Array.from(brep.edges), m) : brep.edges;
        return { ...brep, triangles, normals, edges };
    };
    // Which of a component's finished bodies are drawn: a body the scene
    // doesn't show was hidden when the file was saved.
    // (Matched by size and place, nearest first: the B-rep's own mesh of a
    // swept or blended face can stray a little from Fusion's.)
    let shown = null;
    const last = at.states[at.states.length - 1];
    const finals = new Map();
    for (const brep of await at.state(last)) if (brep && brep.finished >= 0 && brep.triangles.length) finals.set(brep.finished, brep);
    if (!records) {
        const drawn = component.bodies.map((body) => boxOf(body.triangles));
        shown = new Map([...finals.keys()].map((k) => [k, null]));
        const pairs = [];
        for (const [k, brep] of finals) {
            const box = boxOf(placed(brep).triangles);
            const size = Math.hypot(box[3] - box[0], box[4] - box[1], box[5] - box[2]);
            drawn.forEach((d, j) => {
                if (!d) return;
                const off = Math.max(...d.map((v, a) => Math.abs(v - box[a])));
                if (off < Math.max(0.05, size * 0.15)) pairs.push([off, k, j]);
            });
        }
        const taken = new Set();
        for (const [, k, j] of pairs.sort((a, b) => a[0] - b[0])) {
            if (shown.get(k) || taken.has(j)) continue;
            shown.set(k, component.bodies[j]);
            taken.add(j);
        }
    }
    const painted = component.bodies.filter((body) => !body.hidden && colorOf(body)).map((body) => ({ body, box: boxOf(body.triangles) })).filter(({ box }) => box);
    const overlapping = (triangles) => {
        const box = boxOf(triangles);
        if (!box) return null;
        let best = null;
        let most = 0;
        for (const { body, box: other } of painted) {
            let shared = 1;
            for (let a = 0; a < 3; a++) shared *= Math.max(0, Math.min(box[a + 3], other[a + 3]) - Math.max(box[a], other[a]));
            // As a share of both boxes, so a big body around a small one
            // doesn't win for being big.
            const size = (b) => (b[3] - b[0]) * (b[4] - b[1]) * (b[5] - b[2]);
            const share = shared / (size(box) + size(other) - shared || 1);
            if (share > most) { most = share; best = body; }
        }
        return best;
    };
    // Colour where the finished model has its shown bodies: a cell grid of
    // their faces' colours, so a face that ends up part of one (a pad that
    // becomes the track) is painted as that part is.
    let grid = null;
    const paintFromFinished = (brep, triangles) => {
        if (!painted.length || !brep.faceStarts?.length) return null;
        if (!grid) {
            const all = boxOf(Float32Array.from(painted.flatMap(({ box }) => [box[0], box[1], box[2], box[3], box[4], box[5]])));
            const size = Math.max(all[3] - all[0], all[4] - all[1], all[5] - all[2]) / 160 || 1;
            grid = { size, cells: new Map() };
            for (const { body } of painted) {
                const one = colorOf(body);
                const q = body.triangles;
                for (let k = 0; k < q.length; k += 9) {
                    const key = [0, 1, 2].map((a) => Math.floor((q[k + a] + q[k + 3 + a] + q[k + 6 + a]) / 3 / size)).join(',');
                    if (grid.cells.has(key)) continue;
                    grid.cells.set(key, body.colors ? [body.colors[k], body.colors[k + 1], body.colors[k + 2]] : one);
                }
            }
        }
        const near = (p) => {
            const c = p.map((v) => Math.floor(v / grid.size));
            for (let r = 0; r <= 2; r++) {
                for (let x = -r; x <= r; x++) for (let y = -r; y <= r; y++) for (let z = -r; z <= r; z++) {
                    if (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) !== r) continue;
                    const hit = grid.cells.get(`${c[0] + x},${c[1] + y},${c[2] + z}`);
                    if (hit) return hit;
                }
            }
            return null;
        };
        const colors = new Float32Array(triangles.length);
        let any = false;
        const starts = [...brep.faceStarts, triangles.length / 9];
        for (let f = 0; f + 1 < starts.length; f++) {
            if (starts[f + 1] <= starts[f]) continue;
            // The face's middle triangle stands for it.
            const t = 9 * Math.floor((starts[f] + starts[f + 1]) / 2);
            const rgb = near([0, 1, 2].map((a) => (triangles[t + a] + triangles[t + 3 + a] + triangles[t + 6 + a]) / 3));
            if (rgb) any = true;
            for (let v = starts[f] * 9; v < starts[f + 1] * 9; v += 3) colors.set(rgb || [0.63, 0.63, 0.63], v);
        }
        return any ? colors : null;
    };
    const stateAt = async (number) => (await at.state(number)).flatMap((brep) => {
        if (!brep || !brep.triangles.length) return [];
        let finished;
        let name;
        if (records) {
            const record = brep.finished >= 0 ? records[brep.finished] : null;
            name = record ? `Body${record.number}` : 'Body';
            finished = byName.get(name);
        } else {
            finished = brep.finished >= 0 ? shown.get(brep.finished) : undefined;
            name = finished?.name || 'Body';
        }
        // A body just as it ends up is drawn from Fusion's own mesh of it.
        const final = finals.get(brep.finished);
        if (finished && final && sameMesh(final.triangles, brep.triangles)) {
            return [{ ...finished, hidden: false, fromBrep: false }];
        }
        const body = placed(brep);
        // A body the finished model no longer shows takes, face by face,
        // the colour of the finished model where the face lies, or else the
        // colour of the shown body whose place best matches its own.
        const look = finished && colorOf(finished) ? finished : overlapping(body.triangles);
        return [{
            name, triangles: body.triangles, normals: body.normals, faceStarts: brep.faceStarts,
            edges: body.edges, edgeStarts: brep.edgeStarts, faceSurfaces: brep.surfaces, fromBrep: true,
            // A finished body the scene doesn't draw was hidden.
            hidden: records ? Boolean(finished?.hidden) : finished === null,
            appearance: finished?.appearance ?? null, faceAppearances: Array.from(brep.faceStarts, () => null),
            // Painted as the body ends up: its faces may change, but Fusion
            // keeps the body's appearance as the timeline rolls back.
            color: look ? colorOf(look) : null,
            // Faces with an appearance of their own, painted with it.
            colors: facesPainted(brep, body.triangles, faceColour, look ? colorOf(look) : null)
                || (finished && colorOf(finished) ? null : paintFromFinished(brep, body.triangles)),
            opacity: look?.opacity,
            appearanceName: look?.appearanceName,
        }];
    });
    stateAt.states = at.states;
    return stateAt;
}

// Per-vertex colours where any face has an appearance of its own, else null.
function facesPainted(brep, triangles, faceColour, colour) {
    const own = (brep.faceMaterials || []).map((id) => faceColour(id));
    if (!own.some(Boolean)) return null;
    const colors = new Float32Array(triangles.length);
    const base = colour || [0.63, 0.63, 0.63];
    own.forEach((rgb, k) => {
        const from = brep.faceStarts[k] * 9;
        const to = k + 1 < own.length ? brep.faceStarts[k + 1] * 9 : colors.length;
        for (let v = from; v < to; v += 3) colors.set(rgb || base, v);
    });
    return colors;
}

// A body's one colour: its own, or the colour most of its faces have. Every
// step asks for the finished bodies', so what was counted is kept.
const mostly = new WeakMap();
function colorOf(body) {
    if (body.color) return body.color;
    const colors = body.colors;
    if (!colors?.length) return null;
    if (!mostly.has(colors)) mostly.set(colors, mostCommon(colors));
    return [...mostly.get(colors)];
}

function mostCommon(colors) {
    const counts = new Map();
    let best = null;
    for (let k = 0; k < colors.length; k += 3) {
        const key = `${colors[k]},${colors[k + 1]},${colors[k + 2]}`;
        const n = (counts.get(key) || 0) + 1;
        counts.set(key, n);
        if (!best || n > counts.get(best)) best = key;
    }
    return best.split(',').map(Number);
}

function sameMesh(a, b) {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false;
    return true;
}

// The box round some triangles: [x0, y0, z0, x1, y1, z1].
function boxOf(triangles) {
    if (!triangles?.length) return null;
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let k = 0; k < triangles.length; k += 3) {
        for (let a = 0; a < 3; a++) {
            box[a] = Math.min(box[a], triangles[k + a]);
            box[a + 3] = Math.max(box[a + 3], triangles[k + a]);
        }
    }
    return box;
}

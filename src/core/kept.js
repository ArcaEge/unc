// What rolling a design back has shown, kept so that going back to a step
// doesn't mesh it again, within a limit for the whole tab.

// The most memory that a tab may come to, in bytes, everything counted: what
// is kept here, the workers, and the page. Less on a device that says it has
// little, or that seems to be a phone or tablet.
const MOST = 3 * 2 ** 30;
export function mostMemory({ deviceMemory: memory, maxTouchPoints: touches = 0 } = globalThis.navigator || {}) {
    if (memory === undefined) return touches > 1 ? MOST / 4 : MOST;
    return memory >= 8 ? MOST : Math.max(MOST / 8, memory * 2 ** 30 / 4);
}
// What the page takes besides, roughly: itself, and the bodies it draws, once
// as they are, once placed and coloured, and once on the graphics card.
const PAGE = 256 * 2 ** 20;
const DRAWN = 3;

const ARRAYS = ['triangles', 'normals', 'edges', 'faceStarts', 'edgeStarts'];

const sizeOf = (body) => ARRAYS.reduce((sum, name) => sum + (body[name]?.byteLength || 0), 0);

// A name for all that a body's mesh is, to the last bit, so that two with the
// same print are the same: its size, and two mixes of 32 bits.
export function printOf(body) {
    let a = 0x811c9dc5;
    let b = 0x9e3779b9;
    const mix = (word) => {
        a = Math.imul(a ^ word, 0x9e3779b1);
        a ^= a >>> 15;
        b = Math.imul(((b << 13) | (b >>> 19)) + word, 0xc2b2ae3d);
        b ^= b >>> 13;
    };
    for (const name of ARRAYS) {
        const array = body[name];
        mix(array ? array.length : -1);
        if (!array) continue;
        const words = new Uint32Array(array.buffer, array.byteOffset, array.byteLength >>> 2);
        for (let k = 0; k < words.length; k++) mix(words[k]);
    }
    return `${sizeOf(body)}.${a >>> 0}.${b >>> 0}`;
}

// The room that all of a design's histories share. `shelf(order)` gives one
// history's part of it, with a Map's has, get and set: from a step (whose
// place among the others `order` tells) to its bodies. A body that is the same
// at several steps is kept once. Past the limit the steps furthest from the
// one last asked for go first, those behind it sooner than those ahead.
export function room(most = mostMemory()) {
    const shelves = new Set();
    const workers = new Map();
    let bytes = 0;
    let biggest = 0;
    const others = () => PAGE + DRAWN * biggest + [...workers.values()].reduce((sum, size) => sum + size, 0);
    const makeRoom = (just) => {
        while (bytes > most - others()) {
            let worst = null;
            let far = 0;
            for (const shelf of shelves) {
                for (const [key, state] of shelf.states) {
                    const away = shelf.order(key) - shelf.at;
                    const off = away < 0 ? -2 * away : away;
                    if (state !== just && off > far) { far = off; worst = [shelf, key]; }
                }
            }
            if (!worst) return;
            worst[0].drop(worst[1]);
        }
    };
    return {
        // What a worker says it takes.
        worker(name, size) { if (size) workers.set(name, size); },
        used: () => ({ kept: bytes, workers: others() - PAGE - DRAWN * biggest, limit: most }),
        clear() { for (const shelf of shelves) shelf.states.clear(); shelves.clear(); workers.clear(); bytes = 0; },
        shelf(order = (key) => key) {
            const meshes = new Map();
            const shelf = {
                states: new Map(),
                order,
                at: 0,
                drop(key) {
                    for (const body of shelf.states.get(key)) {
                        const mesh = body && meshes.get(body.print);
                        if (!mesh || --mesh.uses) continue;
                        meshes.delete(body.print);
                        bytes -= mesh.size;
                    }
                    shelf.states.delete(key);
                },
            };
            shelves.add(shelf);
            return {
                has: (key) => shelf.states.has(key),
                get(key) { shelf.at = order(key); return shelf.states.get(key); },
                set(key, bodies) {
                    if (shelf.states.has(key)) shelf.drop(key);
                    let whole = 0;
                    for (const body of bodies) {
                        if (!body) continue;
                        body.print ||= printOf(body);
                        const size = sizeOf(body);
                        whole += size;
                        const mesh = meshes.get(body.print);
                        if (mesh) {
                            mesh.uses++;
                            for (const name of ARRAYS) if (mesh[name]) body[name] = mesh[name];
                        } else {
                            meshes.set(body.print, { uses: 1, size, ...Object.fromEntries(ARRAYS.map((name) => [name, body[name]])) });
                            bytes += size;
                        }
                    }
                    biggest = Math.max(biggest, whole);
                    shelf.states.set(key, bodies);
                    shelf.at = order(key);
                    makeRoom(bodies);
                },
            };
        },
    };
}

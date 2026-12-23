// The part's bodies as they were after each feature.

import { giveExact } from '../../core/exact.js';
import { room } from '../../core/kept.js';
import { massOf, sameMass } from '../../core/mass.js';
import { newestOnly, workerClient } from '../../core/worker-client.js';
import { joinShapes, kernelShape } from '../../export/kernel-shape.js';
import { ready } from '../../kernels/module.js';
import { finishedShapes, partitionTransmits, readHistory } from './parasolid.js';
import { section } from './sections.js';

// SolidWorks keeps its modelling kernel's (Parasolid's) undo history in the
// part's Contents/Config-0-Partition: the part as it is, and the changes
// back to each earlier state. Each state's bodies are tagged with the
// feature that last changed them, which places each state in the feature
// tree; a step between two kept states shows the earlier one, as nothing
// that changes bodies comes between. The states are read and meshed in a
// worker (history-worker.js).
export async function partHistory(sections, timeline, drawn) {
    const partition = await section(sections, PARTITION);
    if (!partition) return {};
    let opening = null;
    const open = () => (opening ||= openPartHistory(partition));
    // The worker lets go of the history with the design.
    const dispose = () => { opening?.then((history) => history?.close(), () => {}); };
    giveExact(drawn, async () => finishedAs(await (await open())?.finished(), drawn));
    if (!timeline.length) return { dispose };
    const colour = drawn.color || (drawn.colors ? Array.from(drawn.colors.subarray(0, 3)) : null);
    const order = new Map(timeline.map((step, k) => [step.name, k]));
    return {
        dispose,
        rollbackLive: true,
        rollback: async (count) => {
            const history = await open();
            if (!history) throw new Error('this file keeps no history to roll back with');
            // Each state's step: the latest feature its bodies name.
            const steps = history.names.map((names) => Math.max(-1, ...names.map((name) => order.get(name) ?? -1)));
            let best = -1;
            steps.forEach((step, k) => { if (step < count && (best < 0 || step >= steps[best])) best = k; });
            if (best === steps.length - 1) return { bodies: null };
            const bodies = best < 0 || steps[best] < 0 ? [] : await history.state(best);
            return {
                bodies: bodies.map((brep, k) => ({
                    component: 0,
                    body: giveExact({ ...brep, name: `Body${k + 1}`, color: colour, edges: null, fromBrep: true }, async () => {
                        const shape = await history.shape(best, k);
                        return shape && kernelShape(shape);
                    }),
                })),
                replaces: (body) => body === drawn,
            };
        },
    };
}

const PARTITION = 'Contents/Config-0-Partition';

// The finished bodies' shapes as the one body that a part is drawn as, where
// `matrix` puts it (3 by 4 and row by row, centimetres to centimetres). Null
// where they aren't what is drawn, as when it shows another configuration.
function finishedAs(found, drawn, matrix = null) {
    if (!found?.shapes.length) return null;
    const move = (p) => [0, 4, 8].map((k) => matrix[k] * p[0] + matrix[k + 1] * p[1] + matrix[k + 2] * p[2] + matrix[k + 3]);
    if (!sameMass(found.mass, massOf([drawn.triangles]), matrix ? move : undefined)) return null;
    const columns = matrix && [0, 1, 2, 3].flatMap((k) => [matrix[k], matrix[4 + k], matrix[8 + k], k === 3 ? 1 : 0]);
    return joinShapes(found.shapes.map((shape) => kernelShape(shape, columns)));
}

// The same for the parts of an assembly, from their own files: a function that
// gives a body the shape in a part `file`, whose sections `open()` gives. Parts
// used more than once are read once.
export function partShapes() {
    const read = new Map();
    const finished = async (open) => {
        const partition = await section(await open(), PARTITION);
        const history = partition && await openPartHistory(partition);
        try { return await history?.finished(); } finally { history?.close(); }
    };
    return (body, file, open, matrix) => giveExact(body, async () => {
        if (!read.has(file)) read.set(file, finished(open));
        return finishedAs(await read.get(file), body, matrix);
    });
}

const client = workerClient(() => new Worker(new URL('./history-worker.js', import.meta.url), { type: 'module' }));

async function openPartHistory(partition) {
    const kept = room();
    if (client.available) {
        try {
            const key = client.key();
            const copy = partition.slice();
            const { names } = await client.ask({ kind: 'load', key, bytes: copy.buffer }, [copy.buffer]);
            if (!names) return null;
            // One state is meshed at a time; asked for others meanwhile (the
            // timeline being dragged), only the newest waits its turn.
            return {
                names,
                state: newestOnly(async (index) => {
                    const { bodies, memory } = await client.ask({ kind: 'state', key, index });
                    kept.worker('reader', memory);
                    return bodies;
                }, kept.shelf()),
                shape: async (index, body) => (await client.ask({ kind: 'shape', key, index, body })).shape,
                finished: () => client.ask({ kind: 'finished', key }),
                close: () => { client.tell({ kind: 'close', key }); kept.clear(); },
            };
        } catch {
            // A browser that can't start one reads it here.
        }
    }
    await ready();
    const transmits = await partitionTransmits(partition);
    if (!transmits.length) return null;
    const history = readHistory(transmits[0], transmits[1]);
    return {
        names: history.names,
        state: async (index) => history.state(index),
        shape: async (index, body) => history.shape(index, body),
        finished: async () => finishedShapes(history),
        close: history.close,
    };
}

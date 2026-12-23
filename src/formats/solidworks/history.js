// The part's bodies as they were after each feature.

import { room } from '../../core/kept.js';
import { newestOnly, workerClient } from '../../core/worker-client.js';
import { ready } from '../../kernels/module.js';
import { partitionTransmits, readHistory } from './parasolid.js';
import { section } from './sections.js';

// SolidWorks keeps its modelling kernel's (Parasolid's) undo history in the
// part's Contents/Config-0-Partition: the part as it is, and the changes
// back to each earlier state. Each state's bodies are tagged with the
// feature that last changed them, which places each state in the feature
// tree; a step between two kept states shows the earlier one, as nothing
// that changes bodies comes between. The states are read and meshed in a
// worker (history-worker.js).
export async function partHistory(sections, timeline, drawn) {
    if (!timeline.length) return {};
    const partition = await section(sections, 'Contents/Config-0-Partition');
    if (!partition) return {};
    let opening = null;
    const open = () => (opening ||= openPartHistory(partition));
    const colour = drawn.color || (drawn.colors ? Array.from(drawn.colors.subarray(0, 3)) : null);
    const order = new Map(timeline.map((step, k) => [step.name, k]));
    return {
        // The worker lets go of the history with the design.
        dispose: () => { opening?.then((history) => history?.close(), () => {}); },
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
                    body: { ...brep, name: `Body${k + 1}`, color: colour, edges: null, fromBrep: true },
                })),
                replaces: (body) => body === drawn,
            };
        },
    };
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
        close: history.close,
    };
}

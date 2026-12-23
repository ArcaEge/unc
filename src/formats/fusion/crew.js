// The workers that read a design's histories (history-worker.js), from the
// page's side. A design has one crew for all its components and the designs
// it links to, started when its history is first needed.

import { room } from '../../core/kept.js';
import { newestOnly, workerClient } from '../../core/worker-client.js';
import { unzipEntry } from '../../core/zip.js';
import { ready } from '../../kernels/module.js';
import { readBrepBodies, readBrepHistory, readBrepShape } from './brep.js';

const start = () => new Worker(new URL('./history-worker.js', import.meta.url), { type: 'module' });

// How many workers help with a state's faces at most: a core is left for the
// page and one for the worker they help. A device short of memory has none.
function most() {
    const { hardwareConcurrency: cores = 2, deviceMemory: memory = 8 } = globalThis.navigator || {};
    return memory < 4 ? 0 : Math.max(0, Math.min(HELPERS, cores - 2));
}
const HELPERS = 3;

export function historyCrew() {
    let helpers = [];
    const kept = room();
    const dismiss = () => { helpers.forEach((helper) => helper.terminate()); helpers = []; };
    const client = workerClient(start, (message) => {
        if (message.failed) dismiss();
        if (!message.helpers) return;
        try {
            for (let k = most(); k > 0; k--) {
                const helper = start();
                const { port1, port2 } = new MessageChannel();
                helper.onerror = (event) => { event.preventDefault?.(); client.tell({ kind: 'lost' }); };
                helper.postMessage({ kind: 'help', port: port1 }, [port1]);
                client.tell({ kind: 'helper', port: port2 }, [port2]);
                helpers.push(helper);
            }
        } catch {
            // It meshes them all itself.
        }
    });

    // Steps are near each other by their place among the states.
    const shelfOf = (states) => {
        const places = new Map(states.map((number, k) => [number, k]));
        return kept.shelf((number) => places.get(number) ?? 0);
    };

    async function ask(entry) {
        const key = client.key();
        const { method, size } = entry;
        const load = async (message) => {
            const raw = message.raw.slice().buffer;
            return client.ask({ kind: 'load', key, ...message, raw }, [raw]);
        };
        let answer = method === 0 || method === 93 ? await load({ method, size, raw: entry.raw }) : { packed: true };
        if (answer.packed) answer = await load({ method: 0, raw: await unzipEntry(entry) });
        return {
            states: answer.states,
            // One state is worked on at a time; asked for others meanwhile
            // (the timeline being dragged), only the newest waits its turn.
            state: newestOnly(async (number) => {
                const { bodies, memory } = await client.ask({ kind: 'state', key, number });
                kept.worker('reader', memory);
                return bodies;
            }, shelfOf(answer.states)),
            ahead: (numbers) => client.tell({ kind: 'ahead', key, numbers }),
            shape: async (number, k) => (await client.ask({ kind: 'shape', key, number, k })).shape,
        };
    }

    return {
        // Whether work can be done ahead without holding the page up.
        apart: client.available,
        // The history in an archive's entry: its states, and a function giving
        // one state's bodies, as a promise, and another giving one body's exact
        // shape (sabShape's numbers). Without a history there is one
        // state, null: the bodies as they are.
        async open(entry) {
            if (client.available) {
                try {
                    return await ask(entry);
                } catch (error) {
                    if (error.stopped) throw error;
                    // A browser that can't start one reads it here.
                }
            }
            const bytes = await unzipEntry(entry);
            await ready();
            const at = readBrepHistory(bytes, { keep: false });
            if (at) return { states: at.states, state: newestOnly(async (number) => at(number), shelfOf(at.states)), ahead() {}, shape: async (number, k) => at.shape(number, k) };
            const bodies = readBrepBodies(bytes);
            return { states: [null], state: async () => bodies, ahead() {}, shape: async (number, k) => readBrepShape(bytes, k) };
        },
        // Nothing more is to be meshed ahead.
        quiet: () => client.tell({ kind: 'quiet' }),
        stop() { dismiss(); client.stop(); kept.clear(); },
    };
}

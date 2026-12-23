// Keeps SolidWorks parts' Parasolid histories (parasolid.js) off the
// page's own thread: reading one takes a moment and meshing a state can take
// seconds, and the timeline should stay draggable meanwhile.

import { printOf } from '../../core/kept.js';
import { massOf } from '../../core/mass.js';
import { memorySize, ready } from '../../kernels/module.js';
import { finishedShapes, partitionTransmits, readHistory } from './parasolid.js';

// The handler is set at once and each message waits for the WebAssembly
// module: a worker that waited for it at the top would drop the messages it
// is sent meanwhile, and the first ask would never be answered.
const histories = new Map();

onmessage = async ({ data }) => {
    const { id, kind, key } = data;
    try {
        if (kind === 'close') {
            histories.get(key)?.close();
            histories.delete(key);
            return;
        }
        await ready();
        if (kind === 'load') {
            const transmits = await partitionTransmits(new Uint8Array(data.bytes));
            const history = transmits.length ? readHistory(transmits[0], transmits[1]) : null;
            if (history) histories.set(key, history);
            postMessage({ id, names: history ? history.names : null });
            return;
        }
        if (kind === 'state') {
            const history = histories.get(key);
            if (!history) throw new Error('no such state');
            const transfer = [];
            const bodies = history.state(data.index).map(({ triangles, normals, faceStarts }) => {
                transfer.push(triangles.buffer, normals.buffer, faceStarts.buffer);
                return { triangles, normals, faceStarts, print: printOf({ triangles, normals, faceStarts }) };
            });
            postMessage({ id, bodies, memory: memorySize() }, transfer);
            return;
        }
        if (kind === 'shape') {
            const shape = histories.get(key)?.shape(data.index, data.body) || null;
            postMessage({ id, shape }, shape ? [shape.buffer] : []);
            return;
        }
        if (kind === 'finished') {
            const { shapes, mass } = finishedShapes(histories.get(key));
            postMessage({ id, shapes, mass }, shapes.map((shape) => shape.buffer));
        }
    } catch (error) {
        postMessage({ id, error: String(error?.message || error) });
    }
};

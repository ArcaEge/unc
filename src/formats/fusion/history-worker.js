// Keeps Fusion B-rep histories (brep.js) off the page's own thread: a
// big one takes seconds to read and each state a while to mesh, and the
// timeline should stay draggable meanwhile. Each history is loaded once,
// under a key, then asked for one state's bodies at a time.

import { ready } from '../../kernels/module.js';
import { readBrepHistory } from './brep.js';

// The handler is set at once and each message waits for the WebAssembly
// module: a worker that waited for it at the top would drop the messages it
// is sent meanwhile, and the first ask would never be answered.
const histories = new Map();

onmessage = async ({ data }) => {
    const { id, kind, key } = data;
    try {
        await ready();
        if (kind === 'load') {
            const at = readBrepHistory(new Uint8Array(data.bytes), { keep: false });
            if (at) histories.set(key, at);
            postMessage({ id, states: at ? at.states : null });
            return;
        }
        if (kind === 'state') {
            const at = histories.get(key);
            if (!at) throw new Error('no such history');
            // Handed over, not copied: the page keeps each state it is given.
            const bodies = at(data.number);
            const transfer = bodies.flatMap((body) => (body ? [body.triangles, body.normals, body.faceStarts, body.edges, body.edgeStarts].map((array) => array.buffer) : []));
            postMessage({ id, bodies }, transfer);
        }
    } catch (error) {
        postMessage({ id, error: String(error?.message || error) });
    }
};

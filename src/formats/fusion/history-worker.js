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
            const at = readBrepHistory(new Uint8Array(data.bytes));
            if (at) histories.set(key, at);
            postMessage({ id, states: at ? at.states : null });
            return;
        }
        if (kind === 'state') {
            const at = histories.get(key);
            if (!at) throw new Error('no such history');
            // Copies, since the history keeps its own for the next ask.
            const transfer = [];
            const bodies = at(data.number).map((body) => {
                if (!body) return null;
                const out = { ...body };
                for (const name of ['triangles', 'normals', 'faceStarts', 'edges', 'edgeStarts']) {
                    if (ArrayBuffer.isView(body[name])) {
                        out[name] = body[name].slice();
                        transfer.push(out[name].buffer);
                    }
                }
                return out;
            });
            postMessage({ id, bodies }, transfer);
        }
    } catch (error) {
        postMessage({ id, error: String(error?.message || error) });
    }
};

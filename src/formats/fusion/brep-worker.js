// Reads a Fusion file's exact geometry (brep.js) off the page's own
// thread, so that the preview stays responsive while it works: given the
// .smbh file's bytes, it posts back every body's triangles and faces.

import { ready } from '../../kernels/module.js';
import { readBrepBodies } from './brep.js';

// The handler is set at once and each message waits for the WebAssembly
// module: a worker that waited for it at the top would drop the messages it
// is sent meanwhile, and the first ask would never be answered.

onmessage = async ({ data }) => {
    try {
        await ready();
        const bodies = readBrepBodies(new Uint8Array(data));
        const transfer = [];
        for (const body of bodies) {
            if (!body) continue;
            for (const key of ['triangles', 'normals', 'faceStarts', 'edges', 'edgeStarts']) {
                if (ArrayBuffer.isView(body[key])) transfer.push(body[key].buffer);
            }
        }
        postMessage({ bodies }, transfer);
    } catch (error) {
        postMessage({ error: String(error?.message || error) });
    }
};

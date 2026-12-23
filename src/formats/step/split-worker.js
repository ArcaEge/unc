// Divides a big STEP file off the page's own thread: reading millions of
// records takes seconds. pieces.js is the page's side.

import { buffersOf } from './join.js';
import { splitStep } from './split.js';

let split = null;

onmessage = ({ data }) => {
    const { id } = data;
    try {
        if (data.kind === 'open') {
            split = splitStep(new Uint8Array(data.buffer), (share) => postMessage({ share }));
            postMessage({ id, split: split && { items: split.items, shells: split.shells } });
        }
        if (data.kind === 'sizes') postMessage({ id, sizes: split.sizes(data.places, data.roots, data.boxes) });
        if (data.kind === 'outlines') {
            const { files, ...how } = split.outlines(data.workers);
            postMessage({ id, files, ...how }, files.map((file) => file.buffer));
        }
        if (data.kind === 'guess') postMessage({ id, sizes: split.guess() });
        if (data.kind === 'plan') postMessage({ id, plan: split.plan(data.list, data.workers) });
        if (data.kind === 'write') {
            const { bytes, styles } = split.write(data.units);
            postMessage({ id, bytes, styles }, [bytes.buffer]);
        }
        if (data.kind === 'take') {
            const taken = split.take(data.item, data.part, data.meshes);
            postMessage({ id, ...taken }, taken.mesh ? buffersOf(taken.mesh) : []);
        }
    } catch (error) {
        postMessage({ id, error: String(error?.message || error) });
    }
};

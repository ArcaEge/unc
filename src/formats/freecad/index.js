// FreeCAD documents (.FCStd).

import { readFreeCADFile } from './read.js';

// A document's shapes are meshed as it opens; rolling the timeline back
// meshes the features' own shapes, in a mesher started when it's first
// needed and stopped once it has been idle a while.
const IDLE = 60000;

export const freecad = {
    id: 'freecad',
    extensions: { '.fcstd': { label: 'FreeCAD', tier: 'native' } },
    async open({ buffer }, { mesher, sibling, progress, remember }) {
        const worker = mesher();
        let design;
        try {
            design = await readFreeCADFile(buffer, (bytes) => remember(bytes, 'brep', () => worker.mesh(bytes)), { status: progress, sibling });
        } finally {
            worker.stop();
        }
        if (design.rollbackWith) {
            let rolling = null;
            let idle = null;
            let busy = 0;
            const meshWith = (bytes) => {
                clearTimeout(idle);
                rolling ||= mesher();
                busy++;
                const job = rolling.mesh(bytes);
                const done = () => {
                    busy--;
                    if (busy) return;
                    clearTimeout(idle);
                    idle = setTimeout(() => { rolling?.stop(); rolling = null; }, IDLE);
                };
                job.then(done, done);
                return job;
            };
            design.dispose = () => { clearTimeout(idle); rolling?.stop(); rolling = null; };
            design.rollback = (count) => design.rollbackWith(count, meshWith);
            // Fusion's marker rebuilds the model as it is dragged; the
            // shapes FreeCAD saved can be drawn as quickly.
            design.rollbackLive = true;
        }
        return design;
    },
};

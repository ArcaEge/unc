// 3MF files. One is a zip of its own; its picture and slicer details come
// along.

import { named } from '../../core/bodies.js';
import { listZip } from '../../core/zip.js';
import { read3mfFile } from './read.js';

export const threemf = {
    id: '3mf',
    extensions: { '.3mf': { label: '3MF', tier: 'mesh' } },
    async open({ buffer, name }, { read }) {
        return named(await read3mfFile(listZip(new Uint8Array(buffer)), (gcode) => read('gcode', { buffer: gcode })), name);
    },
};

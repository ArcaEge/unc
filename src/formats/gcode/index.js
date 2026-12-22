// Sliced G-code: the path the nozzle prints, as lines.

import { named } from '../../core/bodies.js';
import { readGcodeFile } from './read.js';

export const gcode = {
    id: 'gcode',
    extensions: {
        '.gcode': { label: 'G-code', tier: 'secondary' },
    },
    async open({ buffer, name }) {
        return named(readGcodeFile(buffer), name);
    },
};

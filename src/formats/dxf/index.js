// DXF drawings: each layer's outlines.

import { named } from '../../core/bodies.js';
import { readDxfFile } from './read.js';

export const dxf = {
    id: 'dxf',
    extensions: {
        '.dxf': { label: 'DXF', tier: 'secondary' },
    },
    async open({ buffer, name }) {
        return named(readDxfFile(buffer), name);
    },
};

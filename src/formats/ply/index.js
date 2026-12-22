// PLY meshes, text or binary: 3D scans and some exports.

import { named } from '../../core/bodies.js';
import { readPlyFile } from './read.js';

export const ply = {
    id: 'ply',
    extensions: {
        '.ply': { label: 'PLY', tier: 'mesh' },
    },
    async open({ buffer, name }) {
        return named(readPlyFile(buffer), name);
    },
};

// STL files, text or binary: bare triangle meshes, in millimetres.

import { named } from '../../core/bodies.js';
import { readStlFile } from './read.js';

export const stl = {
    id: 'stl',
    extensions: {
        '.stl': { label: 'STL', tier: 'mesh' },
    },
    async open({ buffer, name }) {
        return named(readStlFile(buffer), name);
    },
};

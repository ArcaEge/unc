// glTF binaries (.glb). The only format that needs three.js, which is an
// optional dependency and loads with the first .glb.

import { named } from '../../core/bodies.js';
import { readGlb } from './read.js';

export const gltf = {
    id: 'gltf',
    extensions: {
        '.glb': { label: 'glTF', tier: 'mesh' },
    },
    async open({ buffer, name }) {
        return named(await readGlb(buffer), name);
    },
};

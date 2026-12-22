// OBJ meshes. Colours come from the material library beside the file, where
// it's there.

import { named } from '../../core/bodies.js';
import { objLibraries, readMtl, readObjFile } from './read.js';

export const obj = {
    id: 'obj',
    extensions: { '.obj': { label: 'OBJ', tier: 'mesh' } },
    async open({ buffer, name }, { sibling }) {
        const materials = new Map();
        for (const library of objLibraries(buffer)) {
            try {
                const bytes = await sibling?.(library);
                if (bytes) for (const [material, rgb] of readMtl(bytes)) materials.set(material, rgb);
            } catch { /* colours are a nicety */ }
        }
        return named(readObjFile(buffer, materials), name);
    },
};

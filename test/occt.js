// OpenCascade without a worker, which Node doesn't have in the browser's form.

import occtimportjs from 'occt-import-js';
import { meshShape } from '../src/occt/mesher.js';

let loading = null;
export const mesher = () => ({
    workers: 1,
    async mesh(bytes, format = 'brep', options = {}) {
        const { meshes, root } = meshShape(await (loading ||= occtimportjs()), bytes, format, options);
        return Object.assign(meshes, { root });
    },
    stop() {},
});

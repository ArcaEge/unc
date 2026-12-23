// STEP, IGES and BREP files: finished shapes, meshed by OpenCascade. None has
// a history or sketches.

import { named } from '../../core/bodies.js';
import { readStepFile } from './read.js';

const KIND = { '.step': 'step', '.stp': 'step', '.igs': 'iges', '.iges': 'iges', '.brep': 'brep', '.brp': 'brep' };

export const step = {
    id: 'step',
    extensions: {
        '.step': { label: 'STEP', tier: 'exchange' },
        '.stp': { label: 'STEP', tier: 'exchange' },
        '.igs': { label: 'IGES', tier: 'exchange' },
        '.iges': { label: 'IGES', tier: 'exchange' },
        '.brep': { label: 'BREP', tier: 'exchange' },
        '.brp': { label: 'BREP', tier: 'exchange' },
    },
    async open({ buffer, extension, name }, { mesher, progress, bodies, signal, remember }) {
        // It isn't started for a file whose meshes were kept.
        let worker = null;
        try {
            return named(await readStepFile(buffer, () => (worker ||= mesher()), KIND[extension] || 'step', { name, progress, bodies, signal, remember }), name);
        } finally {
            worker?.stop();
        }
    },
};

// Shapes OpenCascade meshed, as a design's components.

import { design } from '../../core/bodies.js';
import { bodyFrom } from '../../kernels/shared.js';
import { igesDetails, stepDetails, stepText } from './details.js';
import { stepUpAxis } from './up.js';

const TO_CM = [0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 0.1, 0];

// IGES and plain BREP files go the same way, with `format` 'iges' or 'brep'.
export async function readStepFile(buffer, mesh, format = 'step') {
    const all = await mesh(new Uint8Array(buffer), format);
    const meshes = all.filter((m) => m.index.length);
    if (!meshes.length) throw new Error('it holds no shapes this preview can draw');
    const bodies = meshes.map((m, k) => {
        const body = bodyFrom([m], TO_CM);
        body.name = stepText(m.name) || `Body${k + 1}`;
        // A colour per face where the file gives them, else the part's own.
        const faceColours = m.faceColors.map((c) => c || m.color);
        if (faceColours.some(Boolean) && new Set(faceColours.map(String)).size > 1) {
            body.colors = new Float32Array(body.triangles.length);
            faceColours.forEach((rgb, f) => {
                const from = body.faceStarts[f] * 9;
                const to = f + 1 < body.faceStarts.length ? body.faceStarts[f + 1] * 9 : body.colors.length;
                for (let v = from; v < to; v += 3) body.colors.set(rgb || [0.63, 0.63, 0.63], v);
            });
        } else if (faceColours[0] || m.color) {
            body.color = faceColours[0] || m.color;
        }
        return body;
    });
    const result = { ...design(bodies), components: assemblyOf(all.root, all, meshes, bodies) };
    let details = [];
    try {
        if (format === 'step') details = stepDetails(new Uint8Array(buffer));
        if (format === 'iges') details = igesDetails(new Uint8Array(buffer));
    } catch { /* the header is a nicety */ }
    if (format === 'step') {
        const programs = details.filter(([label]) => label === 'Made with' || label === 'Exported by').map(([, value]) => value).join('\n');
        result.upAxis = stepUpAxis(programs, bodies);
    }
    return { ...result, details };
}

// A STEP assembly as components, one for each part or sub-assembly under
// the top, named as the file names them, so the browser lists them as
// Fusion does. A single part, or a file with no tree, stays one list.
function assemblyOf(root, all, meshes, bodies) {
    const flat = [{ name: null, bodies, sketches: [], hidden: [] }];
    const bodyOf = new Map(meshes.map((m, k) => [all.indexOf(m), bodies[k]]));
    const held = (node) => [...(node.meshes || []), ...(node.children || []).flatMap(held)].filter((i) => bodyOf.has(i));
    let top = root;
    while (top && !(top.meshes || []).some((i) => bodyOf.has(i)) && top.children?.length === 1) top = top.children[0];
    const parts = (top?.children || []).filter((child) => held(child).length);
    if (parts.length < 2) return flat;
    const own = (top.meshes || []).filter((i) => bodyOf.has(i)).map((i) => bodyOf.get(i));
    return [
        { name: null, bodies: own, sketches: [], hidden: [] },
        ...parts.map((part, k) => ({ name: stepText(part.name) || `Part${k + 1}`, bodies: held(part).map((i) => bodyOf.get(i)), sketches: [], hidden: [] })),
    ];
}

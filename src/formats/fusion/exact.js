// The bodies' exact shapes, for hidden bodies (which have no display mesh)
// and for telling measuring what each face is.

import { unzipEntry } from '../../core/zip.js';
import { ready } from '../../kernels/module.js';
import { readBrepBodies } from './brep.js';
import { surfaceArea } from './names.js';

// The bodies' exact geometry, or null. Skipped for a very big file, which
// would hold the preview up.
export async function readBreps(entries) {
    const entry = [...entries.entries()].find(([name]) => /Breps\.BlobParts\/[^/]+\.smbh$/.test(name))?.[1];
    if (!entry || entry.size > 6 * 1048576) return null;
    try {
        const bytes = await unzipEntry(entry);
        // In a worker where the browser has them, so the page doesn't
        // stall while the faces are worked out (a second on a big design).
        if (typeof Worker !== 'undefined') {
            try {
                return await new Promise((resolve, reject) => {
                    const worker = new Worker(new URL('./brep-worker.js', import.meta.url), { type: 'module' });
                    worker.onmessage = ({ data }) => { worker.terminate(); if (data.error) reject(new Error(data.error)); else resolve(data.bodies); };
                    worker.onerror = (event) => { worker.terminate(); event.preventDefault?.(); reject(new Error('worker failed')); };
                    const copy = bytes.slice();
                    worker.postMessage(copy.buffer, [copy.buffer]);
                });
            } catch {
                // A browser that can't start one reads them here.
            }
        }
        await ready();
        return readBrepBodies(bytes);
    } catch {
        return null;
    }
}

// Each drawn face's exact surface (a cylinder's radius and axis, a plane,
// ...) for measuring, matched to the B-rep's faces by where they are and
// how big: the display mesh keeps its faces in another order.
export function describeFaces(component, records, breps) {
    const faces = (triangles, starts) => Array.from(starts, (from, k) => {
        const to = k + 1 < starts.length ? starts[k + 1] : triangles.length / 9;
        let area = 0;
        const centre = [0, 0, 0];
        for (let t = from; t < to; t++) {
            const i = t * 9;
            const a = surfaceArea(triangles.subarray(i, i + 9));
            area += a;
            for (let c = 0; c < 3; c++) centre[c] += (a * (triangles[i + c] + triangles[i + 3 + c] + triangles[i + 6 + c])) / 3;
        }
        return { area, centre: centre.map((v) => v / (area || 1)) };
    });
    for (const body of component.bodies) {
        const at = records.findIndex((record) => `Body${record.number}` === body.name);
        const brep = at >= 0 ? breps[at] : null;
        if (!brep || !brep.surfaces || !body.faceStarts) continue;
        if (body.fromBrep) { body.faceSurfaces = brep.surfaces; continue; }
        const drawn = faces(body.triangles, body.faceStarts);
        const exact = faces(brep.triangles, brep.faceStarts).map((face, k) => ({ ...face, surface: brep.surfaces[k] }));
        const taken = new Set();
        body.faceSurfaces = drawn.map((face) => {
            let best = -1;
            let bestDistance = Infinity;
            exact.forEach((candidate, k) => {
                if (taken.has(k) || !candidate.surface) return;
                if (Math.abs(candidate.area - face.area) > Math.max(face.area * 0.05, 1e-4)) return;
                const distance = Math.hypot(...candidate.centre.map((v, c) => v - face.centre[c]));
                if (distance < bestDistance) { bestDistance = distance; best = k; }
            });
            if (best < 0 || bestDistance > 0.05) return null;
            taken.add(best);
            return exact[best].surface;
        });
    }
}


// Draws the bodies that were hidden when the design was saved (so have no
// display mesh) from their exact geometry, the B-rep in Breps.BlobParts,
// whose bodies come in the order of the design's body list. A drawn body
// must have the surface area Fusion recorded for it, within 3%, so a body
// drawn badly is left listed as before. They start switched off, as Fusion
// would show them.
export function drawHiddenBodies(component, records, breps) {
    const still = [];
    for (const name of component.hidden) {
        const at = records.findIndex((record) => `Body${record.number}` === name);
        const record = records[at];
        const brep = at >= 0 ? breps[at] : null;
        const area = brep ? surfaceArea(brep.triangles) : 0;
        if (!brep || !brep.triangles.length || Math.abs(area - record.area) > record.area * 0.03) {
            still.push(name);
            continue;
        }
        component.bodies.push({
            name, triangles: brep.triangles, normals: brep.normals, faceStarts: brep.faceStarts,
            edges: brep.edges, edgeStarts: brep.edgeStarts, area: record.area, hidden: true, fromBrep: true,
            volume: record.volume, centreOfMass: record.centre, inertia: record.inertia,
            faceSurfaces: brep.surfaces,
            // The design's material colour: the B-rep says nothing of looks.
            appearance: null, faceAppearances: Array.from(brep.faceStarts, () => null),
        });
    }
    component.hidden = still;
}

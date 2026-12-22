// OpenCascade, for the formats that hold exact shapes and no meshes: FreeCAD,
// STEP, IGES and BREP. It is occt-import-js, OpenCascade itself compiled to
// WebAssembly, in a worker of its own so the page stays responsive. It is big
// (about 7.6 MB), so it is only fetched when such a file is opened.

// The worker's script. Built from text, since a worker's script must be
// same-origin and occt-import-js usually comes from a CDN: `base` is the
// folder holding occt-import-js.js and .wasm.
const script = (base) => `
    importScripts(${JSON.stringify(`${base}occt-import-js.js`)});
    const ready = occtimportjs({ locateFile: (name) => ${JSON.stringify(base)} + name });
    const mesh = ${meshShape};
    onmessage = async ({ data }) => {
        try {
            const answer = mesh(await ready, data.bytes, data.format);
            postMessage({ id: data.id, ...answer }, answer.meshes.flatMap((m) => [m.position.buffer, m.index.buffer, ...(m.normal ? [m.normal.buffer] : [])]));
        } catch (error) {
            postMessage({ id: data.id, error: String((error && error.message) || error) });
        }
    };`;

// Meshes one BREP, STEP or IGES file with a loaded occt-import-js. It is
// copied into the worker as text, so it can use nothing from outside itself.
export function meshShape(occt, bytes, format) {
    // FreeCAD's own defaults: 0.2% of the size, and about 28 degrees.
    const params = { linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.002, angularDeflection: 0.5 };
    const read = { step: occt.ReadStepFile, iges: occt.ReadIgesFile }[format] || occt.ReadBrepFile;
    const result = read(new Uint8Array(bytes), params);
    if (!result.success) throw new Error('it holds no shape this preview can read');
    return {
        meshes: result.meshes.map((mesh) => ({
            position: Float32Array.from(mesh.attributes.position.array),
            normal: mesh.attributes.normal ? Float32Array.from(mesh.attributes.normal.array) : null,
            index: Uint32Array.from(mesh.index.array),
            faces: mesh.brep_faces.map((face) => [face.first, face.last]),
            // A STEP file names its parts and may colour them.
            name: mesh.name || '',
            color: mesh.color || null,
            faceColors: mesh.brep_faces.map((face) => face.color || null),
        })),
        // A STEP file's assembly tree: names, and which meshes each holds.
        root: result.root || null,
    };
}

// { mesh(bytes, format), stop() }: `mesh` answers with the shape's meshes and
// their `root`.
export function occtMesher(base) {
    const url = URL.createObjectURL(new Blob([script(base)], { type: 'text/javascript' }));
    const worker = new Worker(url);
    URL.revokeObjectURL(url);
    const waiting = new Map();
    let next = 0;
    let broken = null;
    const fail = (error) => {
        broken = error;
        for (const { reject } of waiting.values()) reject(error);
        waiting.clear();
    };
    worker.onmessage = ({ data }) => {
        const job = waiting.get(data.id);
        waiting.delete(data.id);
        if (!job) return;
        if (data.error) job.reject(new Error(data.error));
        else job.resolve(Object.assign(data.meshes, { root: data.root }));
    };
    // A script or WebAssembly file that won't load stops every job.
    worker.onerror = (event) => { event.preventDefault(); fail(new Error("the shape reader couldn't load")); };
    return {
        // `format` is 'brep' (FreeCAD's shapes), 'step' or 'iges'.
        mesh(bytes, format = 'brep') {
            if (broken) return Promise.reject(broken);
            const id = next++;
            const copy = bytes.slice().buffer;
            return new Promise((resolve, reject) => {
                waiting.set(id, { resolve, reject });
                worker.postMessage({ id, bytes: copy, format }, [copy]);
            });
        },
        // Jobs still waiting fail, so nothing waits on them forever.
        stop() { worker.terminate(); fail(new Error('the shape reader was stopped')); },
    };
}

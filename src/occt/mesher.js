// OpenCascade, for the formats that hold exact shapes and no meshes: FreeCAD,
// STEP, IGES and BREP. It is occt-import-js, OpenCascade itself compiled to
// WebAssembly, in a worker of its own so the page stays responsive. It is big
// (about 7.6 MB), so it is only fetched when such a file is opened.

// The worker's script. Built from text, since a worker's script must be
// same-origin and occt-import-js usually comes from a CDN: `base` is the
// folder holding occt-import-js.js and .wasm. The worker is first sent the
// compiled WebAssembly if another already has it; the first compiles it and
// passes it on, so it is fetched once however many workers there are.
const script = (base) => `
    importScripts(${JSON.stringify(`${base}occt-import-js.js`)});
    const locateFile = (name) => ${JSON.stringify(base)} + name;
    const mesh = ${meshShape};
    const withModule = (module) => new Promise((resolve, reject) => {
        const instantiateWasm = (imports, done) => {
            WebAssembly.instantiate(module, imports).then((instance) => done(instance, module), reject);
            return {};
        };
        occtimportjs({ locateFile, instantiateWasm }).then(resolve, reject);
    });
    const load = async (given) => {
        let module = null;
        let occt = null;
        try {
            module = given || await WebAssembly.compileStreaming(fetch(locateFile('occt-import-js.wasm'), { credentials: 'same-origin' }));
            occt = await withModule(module);
        } catch {
            // It then loads as it would by itself, or says why it can't.
            occt = await occtimportjs({ locateFile });
        }
        loaded = true;
        postMessage({ loaded, module });
        return occt;
    };
    let loaded = false;
    let ready = null;
    onmessage = async ({ data }) => {
        if (!ready) { ready = load(data.module); ready.catch(() => {}); return; }
        try {
            const answer = mesh(await ready, data.bytes, data.format);
            postMessage(answer, answer.meshes.flatMap((m) => [m.position.buffer, m.index.buffer, ...(m.normal ? [m.normal.buffer] : [])]));
        } catch (error) {
            postMessage({ error: String((error && error.message) || error), useless: !loaded });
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

// How many workers mesh at once at most: each has an OpenCascade of its own,
// and a core is left for the page. A device short of memory gets one.
function most() {
    const { hardwareConcurrency: cores = 2, deviceMemory: memory = 8 } = globalThis.navigator || {};
    return memory < 4 ? 1 : Math.max(1, Math.min(MOST, cores - 1));
}
const MOST = 3;

// Another worker is started only for this many bytes of shapes or more that
// wait for one. OpenCascade takes about a second for a megabyte, and a worker
// a tenth of one to start.
const PLENTY = 150000;

// { mesh(bytes, format), stop() }: `mesh` answers with the shape's meshes and
// their `root`. Shapes asked for together are meshed side by side.
export function occtMesher(base) {
    const url = URL.createObjectURL(new Blob([script(base)], { type: 'text/javascript' }));
    let workers = [];
    let queue = [];
    let limit = most();
    // Whether the first worker has OpenCascade, which the others wait for,
    // and its compiled WebAssembly to start them with.
    let loaded = false;
    let module = null;
    let broken = null;
    const fail = (error) => {
        broken = error;
        URL.revokeObjectURL(url);
        const jobs = [...workers.map((one) => one.job).filter(Boolean), ...queue];
        for (const { worker } of workers) worker.terminate();
        workers = [];
        queue = [];
        for (const { reject } of jobs) reject(error);
    };
    // One worker too many only hands its job back; the last one's trouble is
    // everyone's.
    const drop = (one) => {
        one.worker.terminate();
        workers = workers.filter((other) => other !== one);
        limit = workers.length;
        if (one.job) queue.unshift(one.job);
        share();
    };
    const start = () => {
        const one = { worker: new Worker(url), job: null };
        one.worker.onmessage = ({ data }) => {
            if (data.loaded) { loaded = true; module ||= data.module; share(); return; }
            if (data.useless && workers.length > 1) { drop(one); return; }
            const { job } = one;
            one.job = null;
            share();
            if (!job) return;
            if (data.error) job.reject(new Error(data.error));
            else job.resolve(Object.assign(data.meshes, { root: data.root }));
        };
        // A script or WebAssembly file that won't load stops every job.
        one.worker.onerror = (event) => {
            event.preventDefault();
            if (workers.length > 1) drop(one); else fail(new Error("the shape reader couldn't load"));
        };
        one.worker.postMessage({ module });
        workers.push(one);
        return one;
    };
    // Gives each idle worker the next shape, and starts another worker while
    // enough is left waiting.
    const share = () => {
        while (queue.length) {
            const enough = () => queue.reduce((sum, job) => sum + job.bytes.length, 0) >= PLENTY;
            const one = workers.find((other) => !other.job) || (loaded && workers.length < limit && enough() ? start() : null);
            if (!one) return;
            one.job = queue.shift();
            const copy = one.job.bytes.slice().buffer;
            one.worker.postMessage({ bytes: copy, format: one.job.format }, [copy]);
        }
    };
    start();
    return {
        // `format` is 'brep' (FreeCAD's shapes), 'step' or 'iges'.
        mesh(bytes, format = 'brep') {
            if (broken) return Promise.reject(broken);
            return new Promise((resolve, reject) => {
                queue.push({ bytes, format, resolve, reject });
                share();
            });
        },
        // Jobs still waiting fail, so nothing waits on them forever.
        stop() { if (!broken) fail(new Error('the shape reader was stopped')); },
    };
}

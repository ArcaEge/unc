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
            const occt = await ready;
            const answer = mesh(occt, data.bytes, data.format, data.options);
            // How much memory OpenCascade holds, which it never gives back.
            answer.memory = occt.HEAPU8 ? occt.HEAPU8.length : 0;
            postMessage(answer, answer.meshes.flatMap((m) => [m.position.buffer, m.index.buffer, ...(m.normal ? [m.normal.buffer] : [])]));
        } catch (error) {
            postMessage({ error: String((error && error.message) || error), useless: !loaded, broken: !(error && error.readable) });
        }
    };`;

// How finely shapes are meshed: a mesh may be off the shape by this share of
// the shape's size. FreeCAD's own default, as is the angle in meshShape.
export const FINENESS = 0.002;

// Meshes one BREP, STEP or IGES file with a loaded occt-import-js. It is
// copied into the worker as text, so it can use nothing from outside itself.
// `deflection` is how far off the shape, in mm, the mesh of a part of a file
// may be, which goes by the size of the whole. `exact` keeps the numbers as
// OpenCascade made them, for a shape that is yet to be placed.
export function meshShape(occt, bytes, format, { deflection = 0, exact = false } = {}) {
    // 0.2% of the size, and about 28 degrees.
    const params = deflection > 0
        ? { linearDeflectionType: 'absolute_value', linearDeflection: deflection, angularDeflection: 0.5 }
        : { linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.002, angularDeflection: 0.5 };
    const read = { step: occt.ReadStepFile, iges: occt.ReadIgesFile }[format] || occt.ReadBrepFile;
    const result = read(new Uint8Array(bytes), params);
    if (!result.success) throw Object.assign(new Error('it holds no shape this preview can read'), { readable: true });
    const Numbers = exact ? Float64Array : Float32Array;
    return {
        meshes: result.meshes.map((mesh) => ({
            position: Numbers.from(mesh.attributes.position.array),
            normal: mesh.attributes.normal ? Numbers.from(mesh.attributes.normal.array) : null,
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
// and a core is left for the page. A device short of memory gets one. Parts of
// one file are known to be small, so more of them can be meshed together, but
// on a phone or tablet, which don't say how much memory they have, only two.
function most(small) {
    const { hardwareConcurrency: cores = 2, deviceMemory: memory, maxTouchPoints: touches = 0 } = globalThis.navigator || {};
    if (memory < 4) return 1;
    const room = small ? (memory === undefined && touches > 1 ? 2 : memory < 8 ? MOST : MOST_SMALL) : MOST;
    return Math.max(1, Math.min(room, cores - 1));
}
const MOST = 3;
const MOST_SMALL = 8;

// Another worker is started only for this many bytes of shapes or more that
// wait for one. OpenCascade takes about a second for a megabyte, and a worker
// a tenth of one to start.
const PLENTY = 150000;

// A worker that holds more memory than this is replaced before its next
// shape: WebAssembly's memory grows for a big shape and never shrinks.
const HEAVY = 600 * 2 ** 20;

// { mesh(bytes, format, options), workers, stop() }: `mesh` answers with the
// shape's meshes and their `root`. Shapes asked for together are meshed side
// by side, up to `workers` of them where they are `small` parts of a file.
export function occtMesher(base) {
    const url = URL.createObjectURL(new Blob([script(base)], { type: 'text/javascript' }));
    let workers = [];
    let queue = [];
    // How many workers there may be, less once one couldn't start.
    let limit = Infinity;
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
        // Bytes that were handed over went with it.
        if (one.job?.given) one.job.reject(new Error('the shape reader stopped'));
        else if (one.job) queue.unshift(one.job);
        share();
    };
    // Ends a worker that has done its job, to be started again when needed.
    const retire = (one) => {
        one.worker.terminate();
        workers = workers.filter((other) => other !== one);
    };
    const start = () => {
        const one = { worker: new Worker(url), job: null };
        one.worker.onmessage = ({ data }) => {
            if (data.loaded) { loaded = true; module ||= data.module; share(); return; }
            if (data.useless && workers.length > 1) { drop(one); return; }
            const { job } = one;
            one.job = null;
            // After running out of memory, or anything else it didn't expect,
            // OpenCascade can't be used again.
            if (!data.useless && (data.memory > HEAVY || data.broken)) retire(one);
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
            const room = () => workers.length < Math.min(limit, most(queue[0].options.small));
            const one = workers.find((other) => !other.job) || (loaded && (!workers.length || (room() && enough())) ? start() : null);
            if (!one) return;
            one.job = queue.shift();
            const { bytes, format, options } = one.job;
            // Bytes made for this are handed over; a file's own are copied.
            one.job.given = Boolean(options.small) && bytes.byteLength === bytes.buffer.byteLength;
            const raw = one.job.given ? bytes.buffer : bytes.slice().buffer;
            one.worker.postMessage({ bytes: raw, format, options }, [raw]);
        }
    };
    start();
    return {
        get workers() { return Math.min(limit, most(true)); },
        // `format` is 'brep' (FreeCAD's shapes), 'step' or 'iges'. `options`
        // are meshShape's, and `small` for one part of a file of many, whose
        // bytes are given away.
        mesh(bytes, format = 'brep', options = {}) {
            if (broken) return Promise.reject(broken);
            return new Promise((resolve, reject) => {
                queue.push({ bytes, format, options, resolve, reject });
                share();
            });
        },
        // Jobs still waiting fail, so nothing waits on them forever.
        stop() { if (!broken) fail(new Error('the shape reader was stopped')); },
    };
}

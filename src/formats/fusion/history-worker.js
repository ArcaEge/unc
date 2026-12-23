// Keeps Fusion B-rep histories (brep.js) off the page's own thread: a
// big one takes a while to read and each state a while to mesh, and the
// timeline should stay draggable meanwhile. crew.js is the page's side.
//
// One worker reads the histories and answers for them. When a state has a lot
// of faces to mesh it asks the page for helpers: more of these workers, which
// never see the file, only faces with all that it takes to mesh them.

import { printOf } from '../../core/kept.js';
import { closeSab, finishSab, leaveSab, lendSab, meshFaces, meshSab, openSab, sabBodies, sabShape, sabStates, takeSab, walkSab } from '../../kernels/fusion.js';
import { memorySize, ready } from '../../kernels/module.js';
import { unzstd } from '../../kernels/zstd.js';

// How much work (walkSab's measure) a millisecond does, about; how much is
// worth having helpers for; and how much each is lent at a time.
const RATE = 1700;
const PLENTY = 150 * RATE;
const SHARE = 25 * RATE;
// How long this works before it looks at its messages, in milliseconds.
const SLICE = 8;

// How many bytes of histories are kept open, the ones last used, each taking
// about twenty times that of memory. An assembly can have hundreds. The page
// sends one again that it asks about after that.
const OPEN = 16 << 20;

// By key, the one last used at the end: { file, size }.
const histories = new Map();
let helpers = [];
let asked = false;
// How long a helper may take over its share before it is given up on.
const PATIENCE = 5000;

// What is asked for and not yet begun. One thing is done at a time: what is
// asked of a history already read, then those to read (so that each is done
// with before many more are open), then states meshed ahead ("ahead"), which
// also stop for the others and start again after.
let asks = [];
let busy = false;
// Counts the times that nothing more was to be meshed ahead.
let calls = 0;
const isAhead = ({ kind }) => kind === 'ahead';
const nextAsk = () => {
    const now = asks.findIndex((one) => !isAhead(one) && one.kind !== 'load');
    return now >= 0 ? now : Math.max(0, asks.findIndex((one) => !isAhead(one)));
};

// The handler is set at once and each message waits for the WebAssembly
// module: a worker that waited for it at the top would drop the messages it
// is sent meanwhile, and the first ask would never be answered.
onmessage = ({ data }) => {
    if (data.kind === 'help') help(data.port);
    else if (data.kind === 'helper') addHelper(data.port);
    else if (data.kind === 'lost') lose();
    else if (data.kind === 'quiet') { calls++; asks = asks.filter((ask) => !isAhead(ask)); }
    else asks.push(data);
    if (!busy) work();
};

async function work() {
    busy = true;
    while (asks.length) {
        // What the page asks next about one just read comes first.
        if (asks.every(({ kind }) => kind === 'load')) await turn();
        const [ask] = asks.splice(nextAsk(), 1);
        const { id } = ask;
        try {
            await ready();
            if (ask.kind === 'load') postMessage({ id, ...load(ask) });
            if (ask.kind === 'state') {
                const file = fileOf(ask.key);
                const bodies = ask.number === null ? sabBodies(file, null) : await state(file, ask.number);
                // Handed over, not copied: the page keeps each state it is given.
                const transfer = bodies.flatMap((body) => (body ? [body.triangles, body.normals, body.faceStarts, body.edges, body.edgeStarts].map((array) => array.buffer) : []));
                for (const body of bodies) if (body) body.print = printOf(body);
                postMessage({ id, bodies, memory: memorySize() + helpers.reduce((sum, helper) => sum + helper.memory, 0) }, transfer);
            }
            if (ask.kind === 'shape') {
                const shape = sabShape(fileOf(ask.key), ask.number, ask.k);
                postMessage({ id, shape }, shape ? [shape.buffer] : []);
            }
            if (ask.kind === 'ahead') {
                const { numbers } = ask;
                const began = calls;
                const stop = () => calls !== began || asks.some((one) => !isAhead(one));
                while (numbers.length && await state(fileOf(ask.key), numbers[0], stop)) numbers.shift();
                if (numbers.length && calls === began) asks.push(ask);
            }
        } catch (error) {
            postMessage({ id, error: String(error?.message || error), gone: Boolean(error?.gone) });
        }
    }
    busy = false;
}

const fileOf = (key) => {
    const history = histories.get(key);
    if (!history) throw Object.assign(new Error('no such history'), { gone: true });
    histories.delete(key);
    histories.set(key, history);
    return history.file;
};

// Reads a history from its archive entry's bytes: its states, or only null,
// the bodies as they are, without any. `packed` when the page has to unpack it.
function load({ key, method, raw, size }) {
    const bytes = method === 93 ? unzstd(new Uint8Array(raw), size) : new Uint8Array(raw);
    if (!bytes) return { packed: true };
    const file = openSab(bytes);
    const states = sabStates(file);
    histories.set(key, { file, size: bytes.length });
    let open = [...histories.values()].reduce((sum, history) => sum + history.size, 0);
    for (const [other, history] of histories) {
        if (open <= OPEN || other === key) break;
        closeSab(history.file);
        histories.delete(other);
        open -= history.size;
    }
    return { states: states?.length ? states : [null] };
}

// Lets messages in.
const channel = new MessageChannel();
const turns = [];
channel.port1.onmessage = () => turns.shift()();
const turn = () => new Promise((resolve) => { turns.push(resolve); channel.port2.postMessage(null); });

// The bodies at a state. With `stop`, a state is meshed ahead: only its faces
// are, to be there when it is asked for, until stop() says that something
// else came up (then the answer is false).
async function state(file, number, stop = null) {
    let left = walkSab(file, number, Boolean(stop));
    if (left >= PLENTY && !asked) {
        asked = true;
        postMessage({ helpers: true });
    }
    let over = false;
    let done = false;
    let answered = () => {};
    const lent = new Set();
    const lend = (helper) => {
        // Smaller shares towards the end, so that all finish together.
        const share = !done && !helper.gone && left > SHARE ? lendSab(file, Math.min(SHARE, left / (helpers.length + 1))) : null;
        if (!share) return;
        left = share.left;
        lent.add(share);
        helper.mesh(share.bytes, (answer) => {
            if (over) return;
            lent.delete(share);
            takeSab(file, share, answer);
            lend(helper);
            answered();
        });
    };
    try {
        while (!done || lent.size) {
            for (const helper of helpers) if (!helper.busy) lend(helper);
            const until = performance.now() + SLICE;
            while (!done && performance.now() < until) done = meshSab(file, 1);
            left -= SLICE * RATE;
            if (!done) await turn();
            else if (lent.size) {
                const late = await new Promise((resolve) => {
                    const timer = setTimeout(resolve, PATIENCE, true);
                    answered = () => { clearTimeout(timer); resolve(false); };
                });
                if (late) lose();
            }
            if (stop?.()) return false;
        }
        return stop ? true : finishSab(file);
    } finally {
        over = true;
        leaveSab(file);
    }
}

function addHelper(port) {
    let answer = null;
    const helper = {
        busy: false,
        gone: false,
        memory: 0,
        mesh(bytes, done) {
            helper.busy = true;
            answer = done;
            port.postMessage(bytes, [bytes.buffer]);
        },
        // Its share comes back as it went.
        lose() {
            helper.gone = true;
            port.close();
            if (helper.busy) answer(null);
        },
    };
    port.onmessage = ({ data }) => {
        helper.busy = false;
        helper.memory = data.memory;
        answer(data.answer);
    };
    helpers.push(helper);
}

// Goes on without helpers: one stopped, or never answered.
function lose() {
    const lost = helpers;
    helpers = [];
    for (const helper of lost) helper.lose();
}

// A helper's whole job.
function help(port) {
    port.onmessage = async ({ data }) => {
        let answer = null;
        try {
            await ready();
            answer = meshFaces(data);
        } catch {
            // The faces are meshed by whoever lent them.
        }
        port.postMessage({ answer, memory: memorySize() }, answer ? [answer.buffer] : []);
    };
}

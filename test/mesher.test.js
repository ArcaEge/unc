// How shapes are shared out between OpenCascade's workers.

import assert from 'node:assert/strict';
import test from 'node:test';
import { occtMesher } from '../src/occt/mesher.js';

// Workers that answer when the test says so.
function workers(t, cores) {
    const made = [];
    class Fake {
        constructor() { this.jobs = []; this.gone = false; made.push(this); }
        postMessage(data) { if ('module' in data) this.module = data.module; else this.jobs.push(data); }
        terminate() { this.gone = true; }
        load() { this.onmessage({ data: { loaded: true, module: 'compiled' } }); }
        answer(memory = 0) { this.onmessage({ data: { meshes: [new Uint8Array(this.jobs.shift().bytes)[0]], root: null, memory } }); }
        fail(message, broken) { this.jobs.shift(); this.onmessage({ data: { error: message, broken, useless: false } }); }
        crash() { this.onerror({ preventDefault() {} }); }
    }
    const was = { Worker: globalThis.Worker, navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator') };
    globalThis.Worker = Fake;
    Object.defineProperty(globalThis, 'navigator', { value: { hardwareConcurrency: cores }, configurable: true });
    t.after(() => {
        globalThis.Worker = was.Worker;
        if (was.navigator) Object.defineProperty(globalThis, 'navigator', was.navigator); else delete globalThis.navigator;
    });
    return made;
}
const shape = (first, size = 200000) => { const bytes = new Uint8Array(size); bytes[0] = first; return bytes; };
const settled = () => new Promise((resolve) => { setTimeout(resolve); });

test('starts more workers for big shapes, once the first has loaded', async (t) => {
    const made = workers(t, 8);
    const mesher = occtMesher('https://example.com/');
    const answers = [1, 2, 3, 4, 5].map((k) => mesher.mesh(shape(k)));
    assert.equal(made.length, 1);
    made[0].load();
    assert.equal(made.length, 3);
    assert.deepEqual(made.map((one) => one.module), [null, 'compiled', 'compiled']);
    assert.deepEqual(made.map((one) => one.jobs.length), [1, 1, 1]);
    made[2].answer(); made[2].answer(); made[2].answer(); made[1].answer(); made[0].answer();
    assert.deepEqual((await Promise.all(answers)).map(([first]) => first), [1, 2, 3, 4, 5]);
    mesher.stop();
    assert.ok(made.every((one) => one.gone));
});

test('keeps to one worker for small shapes, and on few cores', async (t) => {
    let made = workers(t, 8);
    let mesher = occtMesher('https://example.com/');
    for (let k = 0; k < 5; k++) mesher.mesh(shape(k, 1000)).catch(() => {});
    made[0].load();
    assert.equal(made.length, 1);
    mesher.stop();
    made = workers(t, 2);
    mesher = occtMesher('https://example.com/');
    for (let k = 0; k < 5; k++) mesher.mesh(shape(k)).catch(() => {});
    made[0].load();
    assert.equal(made.length, 1);
    mesher.stop();
});

test('a worker that fails hands its shape to the others; the last one ends it', async (t) => {
    const made = workers(t, 3);
    const mesher = occtMesher('https://example.com/');
    const answers = [1, 2, 3].map((k) => mesher.mesh(shape(k)));
    made[0].load();
    assert.equal(made.length, 2);
    made[1].crash();
    made[0].answer(); made[0].answer();
    assert.deepEqual((await Promise.all(answers.slice(0, 2))).map(([first]) => first), [1, 2]);
    assert.equal(made.length, 2);
    made[0].crash();
    await assert.rejects(answers[2], { message: "the shape reader couldn't load" });
    await assert.rejects(mesher.mesh(shape(4)), { message: "the shape reader couldn't load" });
});

test('stopping fails what is waiting', async (t) => {
    const made = workers(t, 8);
    const mesher = occtMesher('https://example.com/');
    const answers = [1, 2, 3, 4, 5].map((k) => mesher.mesh(shape(k)).then(() => null, (error) => error.message));
    made[0].load();
    mesher.stop();
    await settled();
    assert.deepEqual(new Set(await Promise.all(answers)), new Set(['the shape reader was stopped']));
});

test('parts of one file get a worker for each core but one, up to eight', async (t) => {
    let made = workers(t, 6);
    let mesher = occtMesher('https://example.com/');
    assert.equal(mesher.workers, 5);
    const given = Array.from({ length: 12 }, (_, k) => shape(k));
    given.forEach((bytes) => mesher.mesh(bytes, 'step', { small: true, deflection: 0.5 }).catch(() => {}));
    made[0].load();
    assert.equal(made.length, 5);
    assert.deepEqual(made[0].jobs[0].options, { small: true, deflection: 0.5 });
    // Their bytes are handed over, not copied.
    assert.equal(made[0].jobs[0].bytes, given[0].buffer);
    mesher.stop();
    made = workers(t, 32);
    mesher = occtMesher('https://example.com/');
    assert.equal(mesher.workers, 8);
    mesher.stop();
});

test('a worker that has grown large, or has failed, is replaced', async (t) => {
    const made = workers(t, 2);
    const mesher = occtMesher('https://example.com/');
    const answers = [1, 2, 3, 4].map((k) => mesher.mesh(shape(k)).catch((error) => error.message));
    made[0].load();
    made[0].answer(100 * 2 ** 20);
    assert.equal(made.length, 1);
    made[0].answer(700 * 2 ** 20);
    assert.ok(made[0].gone);
    assert.deepEqual([made.length, made[1].module], [2, 'compiled']);
    made[1].fail('memory access out of bounds', true);
    assert.ok(made[1].gone);
    made[2].fail('it holds no shape', false);
    assert.ok(!made[2].gone);
    assert.deepEqual((await Promise.all(answers)).map((answer) => (Array.isArray(answer) ? answer[0] : answer)), [1, 2, 'memory access out of bounds', 'it holds no shape']);
    mesher.stop();
});

// Asking a worker things and waiting for its answers. The worker is started
// with the first ask and kept. `start` makes it, so that the format can name
// its own script where bundlers see it: new Worker(new URL('./x.js',
// import.meta.url), { type: 'module' }). `other` takes the messages that
// answer nothing.
export function workerClient(start, other = () => {}) {
    let worker = null;
    let asks = 0;
    const waiting = new Map();
    const running = () => {
        if (worker) return worker;
        worker = start();
        worker.onmessage = ({ data }) => {
            const ask = waiting.get(data.id);
            waiting.delete(data.id);
            if (!ask) { other(data); return; }
            if (data.error) ask.reject(new Error(data.error)); else ask.resolve(data);
        };
        worker.onerror = (event) => {
            event.preventDefault?.();
            other({ failed: true });
            for (const ask of waiting.values()) ask.reject(new Error('the history reader stopped'));
            waiting.clear();
            worker = null;
        };
        return worker;
    };
    return {
        get available() { return typeof Worker !== 'undefined'; },
        // A name for something the worker keeps between asks.
        key: () => `h${asks + 1}`,
        async ask(message, transfer = []) {
            const to = running();
            return new Promise((resolve, reject) => {
                const id = ++asks;
                waiting.set(id, { resolve, reject });
                to.postMessage({ ...message, id }, transfer);
            });
        },
        // A message with no answer.
        tell(message, transfer = []) { worker?.postMessage(message, transfer); },
        // Ends the worker, and all that waits for it with `stopped` on the
        // error. The next ask starts another.
        stop() {
            worker?.terminate();
            worker = null;
            const all = [...waiting.values()];
            waiting.clear();
            for (const ask of all) ask.reject(Object.assign(new Error('the history reader was stopped'), { stopped: true }));
        },
    };
}

// `work(key)`, one key at a time, each answer kept. Asked for others
// meanwhile, only the newest waits its turn; the rest are superseded.
export function newestOnly(work) {
    const done = new Map();
    let busy = false;
    let next = null;
    const run = (key, settle) => {
        busy = true;
        work(key).then(
            (answer) => { done.set(key, answer); settle.resolve(answer); },
            (error) => settle.reject(error),
        ).finally(() => {
            busy = false;
            if (next) {
                const [waitingKey, waiting] = next;
                next = null;
                if (done.has(waitingKey)) waiting.resolve(done.get(waitingKey)); else run(waitingKey, waiting);
            }
        });
    };
    return (key) => {
        if (done.has(key)) return Promise.resolve(done.get(key));
        return new Promise((resolve, reject) => {
            if (!busy) { run(key, { resolve, reject }); return; }
            next?.[1].reject(new Error('superseded'));
            next = [key, { resolve, reject }];
        });
    };
}

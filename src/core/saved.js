// Keeps what took OpenCascade long to mesh on the device's disk, so that the
// same file opens at once the next time. Nothing of it stays in memory.
//
// It is kept in IndexedDB, which browsers keep on disk. Everything here is a
// help and no more: where there is no storage, or it is full or refused (a
// private window), files open as they would without it.

import { VERSION } from '../version.js';

const LIMIT = 500 * 2 ** 20;
// What took less than this to make, in milliseconds, is as well made again.
const SLOW = 1500;
// Files smaller than this are never slow, so they aren't looked for.
const SMALL = 100_000;
// How long the storage may take to answer before the file is opened without it.
const PATIENCE = 3000;

const patiently = (promise) => {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('the storage took too long')), PATIENCE); });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

// Takes the numbers out of some meshes: `tree` is the rest, with where each
// list of numbers is in `parts`, which make up one block of bytes.
const LISTS = { Float32Array, Float64Array, Uint32Array };
export function packed({ meshes, ...rest }) {
    const parts = [];
    let size = 0;
    const tree = {
        ...rest,
        meshes: meshes.map((mesh) => Object.fromEntries(Object.entries(mesh).map(([key, value]) => {
            const type = value?.constructor?.name;
            if (!LISTS[type] || !ArrayBuffer.isView(value)) return [key, value];
            const list = { list: type, at: size, length: value.length };
            parts.push(value);
            // Each starts where any kind of number can.
            const over = value.byteLength % 8;
            if (over) parts.push(new Uint8Array(8 - over));
            size += value.byteLength + (over ? 8 - over : 0);
            return [key, list];
        }))),
    };
    return { tree, parts, size };
}

export function unpacked(tree, buffer) {
    return {
        ...tree,
        meshes: tree.meshes.map((mesh) => Object.fromEntries(Object.entries(mesh).map(([key, value]) => [key, LISTS[value?.list] ? new LISTS[value.list](buffer, value.at, value.length) : value]))),
    };
}

// What is in the storage: `about` says how big each is and when it was last
// used, so that the meshes themselves needn't be read for that.
export function diskStore(name = 'unc') {
    let opening = null;
    const opened = () => (opening ||= new Promise((resolve, reject) => {
        const asked = indexedDB.open(name, 1);
        asked.onupgradeneeded = () => {
            asked.result.createObjectStore('about', { keyPath: 'key' });
            asked.result.createObjectStore('models');
        };
        asked.onsuccess = () => {
            const base = asked.result;
            // Another page may want to change or delete it.
            base.onversionchange = () => { base.close(); opening = null; };
            base.onclose = () => { opening = null; };
            resolve(base);
        };
        asked.onerror = () => reject(asked.error);
        asked.onblocked = () => reject(new Error('the storage is held by another page'));
    }).catch((error) => { opening = null; throw error; }));
    // Does `work` with both stores at once, and gives the answer to the request
    // it returns once all of it is on disk.
    const within = async (mode, work) => {
        const base = await opened();
        return new Promise((resolve, reject) => {
            const deal = base.transaction(['about', 'models'], mode);
            const request = work(deal.objectStore('about'), deal.objectStore('models'));
            deal.oncomplete = () => resolve(request?.result);
            deal.onabort = () => reject(deal.error || new Error('the storage gave up'));
        });
    };
    return {
        list: () => within('readonly', (about) => about.getAll()),
        get: (key) => within('readonly', (_, models) => models.get(key)),
        put: (entry, model) => within('readwrite', (about, models) => { about.put(entry); models.put(model, entry.key); }),
        touch: (entry) => within('readwrite', (about) => { about.put(entry); }),
        remove: (keys) => within('readwrite', (about, models) => { for (const key of keys) { about.delete(key); models.delete(key); } }),
    };
}

const hex = (buffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('');

// A function that gives what `make` does for some bytes, from the disk where
// it was made before by this version. `what` tells apart what is made of the
// same bytes in different ways. `limit` is how many bytes are kept in all:
// past that, what was used longest ago goes first.
//
// `make` gives a list of meshes with `root` and `missing`, or null.
export function savedModels({ limit = LIMIT, slow = SLOW, store = diskStore(), version = VERSION, now = Date.now } = {}) {
    // The latest thing being saved, which the next waits for.
    let saving = Promise.resolve();
    const find = async (key) => {
        const all = await patiently(store.list());
        // What another version made is never used again.
        const old = all.filter((entry) => entry.version !== version);
        if (old.length) await patiently(store.remove(old.map((entry) => entry.key)));
        const entry = all.find((one) => one.key === key);
        if (!entry) return null;
        const model = await store.get(key);
        const buffer = await model?.data.arrayBuffer();
        if (buffer?.byteLength !== entry.size) {
            await store.remove([key]);
            return null;
        }
        store.touch({ ...entry, used: now() }).catch(() => {});
        const { meshes, root, missing } = unpacked(model.tree, buffer);
        return Object.assign(meshes, { root, missing });
    };
    const makeRoom = async (size) => {
        const all = (await store.list()).sort((a, b) => a.used - b.used);
        let total = all.reduce((sum, entry) => sum + entry.size, 0);
        const over = [];
        while (all.length && total + size > limit) {
            const oldest = all.shift();
            total -= oldest.size;
            over.push(oldest.key);
        }
        if (over.length) await store.remove(over);
        return all;
    };
    const keep = async (key, tree, data) => {
        const entry = { key, version, size: data.size, used: now() };
        const rest = await makeRoom(data.size);
        try {
            await store.put(entry, { tree, data });
        } catch (error) {
            // The browser allows less than `limit`: one more try, with all of
            // what it does allow.
            if (error?.name !== 'QuotaExceededError' || !rest.length) throw error;
            await store.remove(rest.map((one) => one.key));
            await store.put(entry, { tree, data });
        }
    };
    const saved = async (bytes, what, make) => {
        if (bytes.length < SMALL) return make();
        let key = null;
        try {
            key = `${version} ${what} ${bytes.length} ${hex(await crypto.subtle.digest('SHA-256', bytes))}`;
            const found = await find(key);
            if (found) return found;
        } catch { /* it is made as if there were no storage */ }
        const began = performance.now();
        const made = await make();
        if (key && made && performance.now() - began >= slow) {
            const { root = null, missing = [] } = made;
            const { tree, parts, size } = packed({ meshes: [...made], root, missing });
            // One model shouldn't push out all the others.
            if (size && size <= limit / 2) {
                // The numbers are copied now: what is done with them next is
                // the format's own business.
                const data = new Blob(parts);
                saving = saving.then(() => keep(key, tree, data)).catch(() => {});
            }
        }
        return made;
    };
    // Done once all there is to save is saved.
    saved.settled = () => saving;
    return saved;
}

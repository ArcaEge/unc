// Records what unc makes of a folder of real files, and later says what has
// changed. For checking a change against designs that can't be in the repo:
//
//     node scripts/snapshot.mjs ~/samples --write     before the change
//     node scripts/snapshot.mjs ~/samples             after it
//
// The record is unc-snapshot.json in that folder: a digest for each design,
// and for a few steps of its timeline rolled back.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createUnc } from '../src/index.js';
import { mesher } from '../test/occt.js';

const [folder, flag] = process.argv.slice(2);
if (!folder) { console.error('usage: node scripts/snapshot.mjs <folder> [--write]'); process.exit(2); }
const record = join(folder, 'unc-snapshot.json');
const unc = createUnc({ mesher });

function digest(value) {
    const hash = createHash('sha256');
    const seen = new Set();
    const add = (v) => {
        if (typeof v === 'function') return;
        if (ArrayBuffer.isView(v)) { hash.update(v.constructor.name); hash.update(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)); return; }
        if (!v || typeof v !== 'object') { hash.update(`${typeof v}:${String(v)};`); return; }
        if (seen.has(v)) return;
        seen.add(v);
        if (v instanceof Map || v instanceof Set) { add([...v]); return; }
        for (const key of Object.keys(v).sort()) if (v[key] !== undefined && typeof v[key] !== 'function') { hash.update(`${key}=`); add(v[key]); }
    };
    add(value);
    return hash.digest('hex').slice(0, 16);
}

const found = {};
async function note(name, open) {
    try {
        const design = await open();
        if (design.kind === 'collection') {
            for (const entry of design.entries) if (entry.format && !entry.encrypted) await note(`${name} > ${entry.path}`, () => entry.open());
            return;
        }
        found[name] = digest(design);
        const steps = design.timeline?.length || 0;
        if (design.rollback) {
            for (const count of new Set([0, 1, steps >> 2, steps >> 1, (3 * steps) >> 2, Math.max(0, steps - 1)])) {
                found[`${name} @ ${count}`] = await design.rollback(count).then((state) => digest(state.bodies), (error) => `error: ${error.message}`);
            }
        }
        design.dispose?.();
    } catch (error) {
        found[name] = `error: ${error.message}`;
    }
}
const quiet = console.error;
console.error = () => {};
for (const name of readdirSync(folder, { recursive: true }).sort()) {
    const file = join(folder, name);
    if (statSync(file).isFile() && unc.formatOf(name)) await note(relative(folder, file), () => unc.open(readFileSync(file), { name }));
}
console.error = quiet;

if (flag === '--write' || !existsSync(record)) {
    writeFileSync(record, `${JSON.stringify(found, null, 1)}\n`);
    console.log(`${Object.keys(found).length} results recorded in ${record}`);
} else {
    const before = JSON.parse(readFileSync(record, 'utf8'));
    const changed = [...new Set([...Object.keys(before), ...Object.keys(found)])].filter((name) => before[name] !== found[name]);
    for (const name of changed) console.log(`${name}: ${before[name] ?? 'new'} -> ${found[name] ?? 'gone'}`);
    console.log(`${Object.keys(found).length} results, ${changed.length} changed`);
    process.exitCode = changed.length ? 1 : 0;
}
process.exit();

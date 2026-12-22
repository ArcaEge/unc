// Builds the Rust in crates/ into src/kernels/unc.wasm.

import { execFileSync } from 'node:child_process';
import { copyFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const target = 'wasm32-unknown-unknown';
execFileSync('cargo', ['build', '--release', '--locked', '--target', target], { cwd: root, stdio: 'inherit' });
const out = `${root}src/kernels/unc.wasm`;
copyFileSync(`${root}target/${target}/release/unc.wasm`, out);
console.log(`src/kernels/unc.wasm: ${(statSync(out).size / 1024).toFixed(0)} KB`);

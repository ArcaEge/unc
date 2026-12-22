# Building and releasing

You need Node 20 or later and Rust through [rustup](https://rustup.rs), which picks the version and the WebAssembly target from `rust-toolchain.toml`.

```sh
npm install
npm run build     # crates/ -> src/kernels/unc.wasm
npm test          # the layout checks, then the tests
npm pack          # unc-<version>.tgz
```

`unc.wasm` isn't in git, so build it once after cloning and again after changing any Rust.

## Checking against real files

The tests use small files made in code. For the rest, keep a folder of real designs outside the repo and compare before and after a change:

```sh
npm run snapshot -- ~/samples --write     # before
npm run snapshot -- ~/samples             # after: lists what changed
```

## Releasing

1. Set the new version in `package.json` and in `Cargo.toml` (under `[workspace.package]`), then run `npm install` and `npm run build` so both lock files follow. `npm run check` fails if they disagree.
2. Commit that to `main`.
3. Make a release on GitHub with a new tag, `v` and the version: `v0.1.0`.

The Build workflow runs for the tag, tests it, and attaches `unc-0.1.0.tgz` to the release. That file's address is what other projects install.

unc isn't published to npm, and `"private": true` in `package.json` stops that happening by accident.

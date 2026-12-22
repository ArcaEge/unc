# Building and releasing

You need Node 20 or later and Rust through [rustup](https://rustup.rs), which picks the version and the WebAssembly target from `rust-toolchain.toml`.

```sh
npm install
npm run build     # crates/ -> src/kernels/unc.wasm
npm test          # the layout checks, then the tests
npm pack          # arcaege-unc-<version>.tgz
```

`unc.wasm` isn't in git, so build it once after cloning and again after changing any Rust.

## Checking against real files

The tests use small files made in code. For the rest, keep a folder of real designs outside the repo and compare before and after a change:

```sh
npm run snapshot -- ~/samples --write     # before
npm run snapshot -- ~/samples             # after: lists what changed
```

## Releasing

The package is [`@arcaege/unc`](https://www.npmjs.com/package/@arcaege/unc) on npm.

1. Set the new version in `package.json` and in `Cargo.toml` (under `[workspace.package]`), then run `npm install` and `npm run build` so both lock files follow. `npm run check` fails if they disagree.
2. Commit that to `main`.
3. Push a tag, `v` and the version: `git tag v0.1.1 && git push origin v0.1.1`.

The Build workflow then builds, tests and publishes that version. npm trusts this repository's `release.yml` directly ([trusted publishing](https://docs.npmjs.com/trusted-publishers/)), so it needs no token. A tag whose version is already on npm publishes nothing.

### The first version

npm can only trust a workflow for a package that exists, so the first version needs a token, for that one run:

1. On npmjs.com, make a granular access token with "Bypass two-factor authentication" ticked, "Read and write (publish and stage)" on all packages, and a short expiry. npm stops accepting these for publishing in January 2027.
2. Save it in this repository as an Actions secret named `NPM_TOKEN`.
3. Push the `v0.1.0` tag.
4. Once it is on npm, delete the secret and the token.

### Before the second version

In the package's settings on npmjs.com, add a trusted publisher: GitHub Actions, user `ArcaEge`, repository `unc`, workflow `release.yml`, no environment, with `npm publish` allowed. Do this within two days of pushing the next tag, because npm drops a new trusted publisher that hasn't published anything by then. After that first use it stays.

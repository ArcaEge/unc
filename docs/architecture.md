# How it fits together

```
src/
  index.js      createUnc and open: picks the format, runs it, finishes the design
  kit.js        what plugins build with
  core/         download, zip, names, progress, errors, timeline steps, workers
  kernels/      loads unc.wasm and passes numbers in and out of it
  occt/         OpenCascade in a worker, for FreeCAD, STEP, IGES and BREP
  assembly/     joints and dragging
  measure/      curves, faces, distances, mass
  formats/      one folder for each kind of file
crates/
  geometry/     surfaces, meshing a face, bodies from triangles, distances
  fusion/       Fusion's exact shapes and their history
  parasolid/    SolidWorks' exact shapes and their history
  wasm/         the functions JavaScript calls; everything above in one module
types/          the public API's types, written by hand
```

## What happens when a file opens

1. `open` finds the format from the name (or `format`, or a source's `kind`).
2. The file downloads while `unc.wasm` loads.
3. The format's `open` turns the bytes into a design.
4. `core/finish.js` fills in what every design has: each step's kind, title and labels, the unit, `mechanism()` and `properties()`.

A zip gives a collection, and each entry goes through the same steps when it is opened.

## Rules that keep it apart

- A format knows only its own files. It imports nothing from another format; what two need goes in `core/` or `kernels/`, and a file inside a file goes through `ctx.read`.
- Nothing outside `formats/` knows a format's name but the list in `index.js`.
- Nothing touches the page. Progress and errors are data or plain sentences, never HTML.
- Files that run in a worker reach only relative imports, because a page's import map doesn't apply there.

`npm run check` checks the first, second and last.

## Rust

JavaScript reads the containers and the text; Rust does the arithmetic on exact shapes, where there is a lot of it. The two pass flat lists of numbers through the module's memory: `src/kernels/shared.js` with `crates/wasm/src/shared.rs`, `fusion.js` with `fusion.rs`, `parasolid.js` with `parasolid.rs`. Change both sides of a pair together.

The module takes `sin`, `cos` and the rest from JavaScript, and the code keeps its sums in a fixed order, so the same file gives the same triangles everywhere, to the last bit. That is what makes it possible to check a change by comparing results.

## Workers

Fusion's and SolidWorks' histories are read in a worker each, since one state can take seconds. `core/worker-client.js` is the page's side of it. Where there are no workers (Node), the same code runs in place.

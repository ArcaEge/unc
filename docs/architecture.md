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
  export/       writes bodies as STEP, 3MF and STL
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
4. `core/finish.js` fills in what every design has: each step's kind, title and labels, the unit, `mechanism()`, `properties()` and `export()`.

A zip gives a collection, and each entry goes through the same steps when it is opened.

## Rules that keep it apart

- A format knows only its own files. It imports nothing from another format; what two need goes in `core/` or `kernels/`, and a file inside a file goes through `ctx.read`.
- Nothing outside `formats/` knows a format's name but the list in `index.js`.
- Nothing touches the page. Progress and errors are data or plain sentences, never HTML.
- Files that run in a worker reach only relative imports, because a page's import map doesn't apply there.

`npm run check` checks the first, second and last.

## Rust

JavaScript reads the containers and the text; Rust does the arithmetic on exact shapes, where there is a lot of it, and unpacks Zstandard. The two pass flat lists of numbers through the module's memory: `src/kernels/shared.js` with `crates/wasm/src/shared.rs`, `fusion.js` with `fusion.rs`, `parasolid.js` with `parasolid.rs`, `zstd.js` with `zstd.rs`. Change both sides of a pair together.

The module takes `sin`, `cos` and the rest from JavaScript, and the code keeps its sums in a fixed order, so the same file gives the same triangles everywhere, to the last bit. That is what makes it possible to check a change by comparing results.

## Workers

Fusion's and SolidWorks' histories are read in workers, since one state can take seconds. `core/worker-client.js` is the page's side of it. Where there are no workers (Node), the same code runs in place.

A Fusion design has a crew of its own (`formats/fusion/crew.js`). One worker reads the history and answers for it. When a state has a lot of faces to mesh, up to three more help, leaving a core for the page. They never see the file: each is lent some faces with all it takes to mesh them (`crates/fusion/src/jobs.rs`), so they need little memory. The worker keeps only the histories last asked about open, up to 16 MB of them, and is sent one again that it has let go of: an assembly can have hundreds. A helper that fails or doesn't answer is done without. `design.dispose()` ends the crew and gives its memory back.

## Exact shapes in an export

A body doesn't carry its exact shape, since it is only wanted when it is exported. A format that can read one says how with `giveExact(body, read)`, or `exactFrom(design, read)` for every finished body (`core/exact.js`). Fusion's comes from the worker that has the history (`Sab::shape` in `crates/fusion/src/shape.rs`), as numbers that `export/kernel-shape.js` turns into the shape `export/step.js` writes: vertices, edges with their curves, and shells of faces with their surfaces. SolidWorks' comes the same way from the part's Parasolid history (`crates/parasolid/src/shape.rs`). A curve where two surfaces meet, and a fillet's surface, have no formula there, so points are put on them exactly (`level.rs`) and a spline goes through those. A finished part is drawn from SolidWorks' own mesh, so its shape is only used where it holds as much in the same place (`core/mass.js`): the mesh may be of another configuration. FreeCAD's is read from OpenCascade's text (`formats/freecad/brep-shape.js`). A shape that can't be read or written in full is made of flat faces instead, from the mesh (`export/facets.js`).

## What is kept while rolling back

Each step that has been shown is kept, so that going back to it is immediate, within a limit for the whole tab: 3 GB, or less where the device says it has little memory (`core/kept.js`). A body that a step leaves as it was is kept once however many steps show it. A worker names each body by all its numbers (`printOf`), so the page needn't compare them. Past the limit the steps furthest from the one being shown go, those behind it sooner than those ahead, and are meshed again if they are gone back to.

Browsers don't tell a page what it takes, so it is added up: the meshes kept, the memory of each worker's WebAssembly module, the drawn step three times over (as read, as drawn, and on the graphics card) and 256 MB for the page itself.

## Work done ahead

Once a Fusion design is open and the page is idle, its history is read and the faces of a few likely steps are meshed, so that the first rollback is quick (`core/background.js`, `getReady` in `formats/fusion/rollback.js`). A rollback that is asked for goes first. Opening another file, calling off the opening or `dispose()` stops it. It is left out for big files on a device short of memory, and in Node.

OpenCascade has a worker too, and up to two more while big FreeCAD shapes wait for it (`occt/mesher.js`), as far as the device has cores and memory for them. The first worker compiles OpenCascade and hands it to the others, so it is fetched once.

## What is kept

Rolling a Fusion design back meshes only the faces a step changed. The rest come from the faces meshed for other steps, up to 128 MB of them for all open files, the least recently used going first (`crates/fusion/src/kept.rs`). A face is looked up by everything its mesh is made from, so a kept one is always the one that would have been made. Anything new that meshing a Fusion face depends on has to go into `key_of` in `crates/fusion/src/jobs.rs`.

# Other people's work in unc

unc is GPL-3.0 (see LICENSE). These parts came from elsewhere.

**earcut** (`crates/geometry/src/earcut.rs`, a port to Rust of mapbox/earcut 2.2), ISC licence:

> Copyright (c) 2016, Mapbox
>
> Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.
>
> THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

**fzstd** (bundled in the package, licence beside it), MIT, Copyright (c) 2020 Arjun Barrett.

**Parasolid's base schema** (`src/formats/solidworks/schema.js`): the field list of the published schema 13006, taken from the copy in the MIT-licensed ps-parser project.

**FreeCAD's material list** (`src/formats/freecad/materials.js`): names and densities from the material cards in the FreeCAD repository.

**occt-import-js** isn't part of the package. It is OpenCascade compiled to WebAssembly, LGPL-2.1, and is fetched from `occtBase` when a FreeCAD, STEP, IGES or BREP file is opened.

//! The functions unc's WebAssembly module exports, one file for what every
//! format shares and one for each format with Rust of its own. The JavaScript
//! side is src/kernels/.

#![allow(static_mut_refs)]

mod buffers;
mod fusion;
mod parasolid;
mod shared;
mod zstd;

/// How many surfaces are kept (for tests).
#[no_mangle]
pub extern "C" fn surface_count() -> usize {
    unc_geometry::surface_count()
}

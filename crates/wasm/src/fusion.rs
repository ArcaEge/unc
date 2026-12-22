//! Fusion's exact geometry (the unc-fusion crate).

use crate::buffers::*;
use unc_geometry::faces;

static mut SABS: Vec<Option<Box<unc_fusion::Sab>>> = Vec::new();

/// Reads the file in `bytes`: a handle, or -1 when it isn't an ASM binary
/// file.
#[no_mangle]
pub extern "C" fn sab_open() -> i32 {
    unsafe {
        let sab = unc_fusion::read(&BYTES);
        BYTES = Vec::new();
        match sab {
            None => -1,
            Some(sab) => {
                SABS.push(Some(Box::new(sab)));
                (SABS.len() - 1) as i32
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn sab_close(handle: usize) {
    unsafe {
        if handle < SABS.len() {
            SABS[handle] = None;
        }
    }
}

/// The history's state numbers, in `result`: how many, or -1 with no
/// history.
#[no_mangle]
pub extern "C" fn sab_states(handle: usize) -> i32 {
    unsafe {
        let Some(sab) = SABS.get(handle).and_then(|s| s.as_ref()) else { return -1 };
        match sab.states() {
            None => -1,
            Some(list) => {
                RESULT = list.to_vec();
                list.len() as i32
            }
        }
    }
}

/// The design's bodies (`state` 0) or the model's at state `number`
/// (`state` 1), laid out as src/kernels/fusion.js reads them: 1, or 0
/// where the file's records don't make sense.
#[no_mangle]
pub extern "C" fn sab_bodies(handle: usize, state: u32, number: f64) -> i32 {
    unsafe {
        let Some(sab) = SABS.get_mut(handle).and_then(|s| s.as_mut()) else { return 0 };
        let Ok(bodies) = sab.bodies(if state != 0 { Some(number) } else { None }) else { return 0 };
        RESULT = vec![bodies.len() as f64];
        FLOATS = Vec::new();
        WHOLES = Vec::new();
        TEXT = Vec::new();
        for body in &bodies {
            let Some(b) = body else {
                RESULT.push(0.0);
                continue;
            };
            RESULT.extend_from_slice(&[
                1.0,
                b.finished,
                b.faces as f64,
                b.triangles.len() as f64,
                b.normals.len() as f64,
                b.face_starts.len() as f64,
                b.edges.len() as f64,
                b.edge_starts.len() as f64,
            ]);
            FLOATS.extend_from_slice(&b.triangles);
            FLOATS.extend_from_slice(&b.normals);
            FLOATS.extend_from_slice(&b.edges);
            WHOLES.extend_from_slice(&b.face_starts);
            WHOLES.extend_from_slice(&b.edge_starts);
            for s in &b.surfaces {
                use faces::Describe as D;
                let nan = f64::NAN;
                let row: [f64; 9] = match *s {
                    D::None => [0.0, nan, nan, nan, nan, nan, nan, nan, nan],
                    D::Plane { point: p, normal: n } => [1.0, p[0], p[1], p[2], n[0], n[1], n[2], nan, nan],
                    D::Cylinder { point: p, axis: a, radius } => [2.0, p[0], p[1], p[2], a[0], a[1], a[2], radius, nan],
                    D::Cone { point: p, axis: a, angle } => [3.0, p[0], p[1], p[2], a[0], a[1], a[2], angle, nan],
                    D::Sphere { point: p, radius } => [4.0, p[0], p[1], p[2], nan, nan, nan, radius, nan],
                    D::Torus { point: p, axis: a, major, minor } => [5.0, p[0], p[1], p[2], a[0], a[1], a[2], major, minor],
                    D::Spline => [6.0, nan, nan, nan, nan, nan, nan, nan, nan],
                };
                RESULT.extend_from_slice(&row);
            }
            for m in &b.materials {
                match m {
                    None => RESULT.push(-1.0),
                    Some(text) => {
                        RESULT.push(TEXT.len() as f64);
                        TEXT.extend_from_slice(text);
                    }
                }
            }
        }
        1
    }
}

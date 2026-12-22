//! The buffers shared with JavaScript.
//!
//! JavaScript writes numbers into the buffer `scratch` returns (or a file
//! into `bytes`), then calls a function. Results come back in the 16 numbers
//! `out` points to, or in `result`, `floats`, `wholes` and `text`.

pub static mut SCRATCH: Vec<f64> = Vec::new();
pub static mut OUT: [f64; 16] = [0.0; 16];

/// A buffer of at least `n` numbers for JavaScript to write a surface into.
/// It moves when it grows, so JavaScript asks for it before every write.
#[no_mangle]
pub extern "C" fn scratch(n: usize) -> *mut f64 {
    unsafe {
        if SCRATCH.len() < n {
            SCRATCH.resize(n, 0.0);
        }
        SCRATCH.as_mut_ptr()
    }
}

#[no_mangle]
pub extern "C" fn out() -> *const f64 {
    unsafe { OUT.as_ptr() }
}

pub static mut BYTES: Vec<u8> = Vec::new();
pub static mut RESULT: Vec<f64> = Vec::new();
pub static mut FLOATS: Vec<f32> = Vec::new();
pub static mut WHOLES: Vec<u32> = Vec::new();
pub static mut TEXT: Vec<u8> = Vec::new();

/// A buffer of `n` bytes for JavaScript to write a file into.
#[no_mangle]
pub extern "C" fn bytes(n: usize) -> *mut u8 {
    unsafe {
        BYTES = vec![0; n];
        BYTES.as_mut_ptr()
    }
}

#[no_mangle]
pub extern "C" fn result() -> *const f64 {
    unsafe { RESULT.as_ptr() }
}
#[no_mangle]
pub extern "C" fn result_len() -> usize {
    unsafe { RESULT.len() }
}
#[no_mangle]
pub extern "C" fn floats() -> *const f32 {
    unsafe { FLOATS.as_ptr() }
}
#[no_mangle]
pub extern "C" fn wholes() -> *const u32 {
    unsafe { WHOLES.as_ptr() }
}
#[no_mangle]
pub extern "C" fn text() -> *const u8 {
    unsafe { TEXT.as_ptr() }
}
#[no_mangle]
pub extern "C" fn text_len() -> usize {
    unsafe { TEXT.len() }
}

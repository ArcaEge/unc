//! Unpacks Zstandard, which Fusion compresses its files' parts with.
//!
//! A part comes out a piece at a time, so the module never holds a big one
//! whole: its memory can't be given back.

use crate::buffers::*;
use ruzstd::decoding::errors::{FrameDecoderError, ReadFrameHeaderError};
use ruzstd::decoding::{BlockDecodingStrategy, FrameDecoder};
use std::io::Read;

const PIECE: usize = 1 << 20;

struct Unpacking {
    packed: Vec<u8>,
    at: usize,
    decoder: FrameDecoder,
    /// Whether a frame is part-way through.
    inside: bool,
}

static mut UNPACKING: Option<Unpacking> = None;

impl Unpacking {
    /// The next piece, in `piece`: how long it is, 0 at the end.
    fn next(&mut self, piece: &mut Vec<u8>) -> Option<usize> {
        piece.resize(PIECE, 0);
        loop {
            if self.inside {
                if self.decoder.can_collect() == 0 && !self.decoder.is_finished() {
                    let mut rest = &self.packed[self.at..];
                    let before = rest.len();
                    self.decoder.decode_blocks(&mut rest, BlockDecodingStrategy::UptoBytes(PIECE)).ok()?;
                    self.at += before - rest.len();
                }
                let n = self.decoder.read(&mut piece[..]).ok()?;
                if n > 0 {
                    return Some(n);
                }
                if self.decoder.is_finished() {
                    self.inside = false;
                }
                continue;
            }
            if self.at >= self.packed.len() {
                return Some(0);
            }
            let mut rest = &self.packed[self.at..];
            let before = rest.len();
            match self.decoder.init(&mut rest) {
                Ok(()) => self.inside = true,
                // A frame with something else in it, to be passed over.
                Err(FrameDecoderError::ReadFrameHeaderError(ReadFrameHeaderError::SkipFrame { length, .. })) => {
                    rest = rest.get(length as usize..)?;
                }
                Err(_) => return None,
            }
            self.at += before - rest.len();
        }
    }
}

/// Starts on the data in `bytes`.
#[no_mangle]
pub extern "C" fn zstd_open() {
    unsafe {
        UNPACKING = Some(Unpacking { packed: std::mem::take(&mut BYTES), at: 0, decoder: FrameDecoder::new(), inside: false });
    }
}

/// Unpacks the next piece into `text`: its length, 0 at the end, or -1 for
/// data this can't read. Either of those ends the unpacking.
#[no_mangle]
pub extern "C" fn zstd_next() -> i32 {
    unsafe {
        let n = UNPACKING.as_mut().and_then(|u| u.next(&mut TEXT));
        if !matches!(n, Some(n) if n > 0) {
            UNPACKING = None;
            TEXT = Vec::new();
        }
        n.map_or(-1, |n| n as i32)
    }
}

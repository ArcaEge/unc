//! The faces meshed lately, kept so that rolling a design back only meshes
//! what a step changed: moving one step usually leaves nearly every face as
//! it was.
//!
//! A face is known by all that its mesh is made from: its file, the record
//! of the surface it lies on, its body's transform, and every point of its
//! boundary, to the last bit. So one that is found is the one that would
//! have been made, whichever step it was made for.

use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;
use unc_geometry::faces::Describe;

/// How many bytes of faces are kept at most, for all files together. A
/// triangle takes 72.
const LIMIT: usize = 128 << 20;
/// What the map and the allocator take for each face, roughly.
const EACH: usize = 160;

/// A face's triangles and normals, placed as its body is, and what it lies
/// on, as its records have it.
pub struct Meshed {
    pub triangles: Vec<f32>,
    pub normals: Vec<f32>,
    pub lies_on: Describe,
}

/// None for a face there is nothing to draw of.
pub type Face = Option<Rc<Meshed>>;

struct Entry {
    face: Face,
    bytes: usize,
    /// The turn it was last used in.
    used: u64,
}

pub struct Kept {
    /// By key, whose first number is the file's.
    faces: HashMap<Vec<u64>, Entry>,
    bytes: usize,
    limit: usize,
    /// Counts the states asked for.
    turn: u64,
    /// Whether this turn's own faces have filled the room.
    full: bool,
    files: u32,
}

impl Kept {
    fn new(limit: usize) -> Kept {
        Kept { faces: HashMap::new(), bytes: 0, limit, turn: 0, full: false, files: 0 }
    }

    fn turn(&mut self) {
        self.turn += 1;
        self.full = false;
    }

    fn find(&mut self, key: &[u64]) -> Option<Face> {
        let entry = self.faces.get_mut(key)?;
        entry.used = self.turn;
        Some(entry.face.clone())
    }

    /// `spare` is for a face nobody has asked for yet, which only takes room
    /// that is free.
    fn keep(&mut self, key: Vec<u64>, face: Face, spare: bool) {
        let bytes = EACH + key.capacity() * 8 + face.as_ref().map_or(0, |f| (f.triangles.capacity() + f.normals.capacity()) * 4);
        if self.full {
            return;
        }
        if self.bytes + bytes > self.limit && (spare || !self.make_room(bytes)) {
            self.full = true;
            return;
        }
        self.bytes += bytes;
        if let Some(old) = self.faces.insert(key, Entry { face, bytes, used: self.turn }) {
            self.bytes -= old.bytes;
        }
    }

    /// Lets go of the faces unused for longest, a quarter of the room at a
    /// time so it isn't done for every face, but of none from this turn.
    fn make_room(&mut self, bytes: usize) -> bool {
        let mut by_turn: BTreeMap<u64, usize> = BTreeMap::new();
        for entry in self.faces.values().filter(|e| e.used < self.turn) {
            *by_turn.entry(entry.used).or_default() += entry.bytes;
        }
        let mut left = self.bytes;
        let mut until = None;
        for (turn, size) in by_turn {
            if left + bytes <= self.limit / 4 * 3 {
                break;
            }
            left -= size;
            until = Some(turn);
        }
        if let Some(until) = until {
            self.faces.retain(|_, e| e.used > until);
            self.bytes = left;
        }
        left + bytes <= self.limit
    }

    fn forget(&mut self, file: u32) {
        let mut gone = 0;
        self.faces.retain(|key, e| {
            let other = key[0] != file as u64;
            if !other {
                gone += e.bytes;
            }
            other
        });
        self.bytes -= gone;
        if self.faces.is_empty() {
            self.faces = HashMap::new();
        }
    }
}

thread_local! {
    static KEPT: RefCell<Kept> = RefCell::new(Kept::new(LIMIT));
}

/// A number no other file has had.
pub fn name_file() -> u32 {
    KEPT.with_borrow_mut(|k| {
        k.files += 1;
        k.files
    })
}

/// Another state is about to be meshed.
pub fn turn() {
    KEPT.with_borrow_mut(|k| k.turn())
}

pub fn find(key: &[u64]) -> Option<Face> {
    KEPT.with_borrow_mut(|k| k.find(key))
}

pub fn keep(key: Vec<u64>, face: Face, spare: bool) {
    KEPT.with_borrow_mut(|k| k.keep(key, face, spare))
}

/// Whether there was no room for a face of the state being meshed.
pub fn full() -> bool {
    KEPT.with_borrow(|k| k.full)
}

/// A file was closed: its faces go.
pub fn forget(file: u32) {
    KEPT.with_borrow_mut(|k| k.forget(file))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn face(floats: usize) -> Face {
        Some(Rc::new(Meshed { triangles: vec![0.0; floats], normals: Vec::new(), lies_on: Describe::None }))
    }

    fn counted(k: &Kept) -> usize {
        k.faces.values().map(|e| e.bytes).sum()
    }

    #[test]
    fn stays_within_its_limit_and_lets_the_oldest_go() {
        let mut k = Kept::new(100_000);
        for turn in 0..50u64 {
            k.turn();
            for n in 0..10 {
                k.keep(vec![1, turn, n], face(250), false);
                assert!(k.bytes <= k.limit);
            }
            assert_eq!(k.bytes, counted(&k));
            assert!(k.find(&[1, turn, 0]).is_some());
        }
        assert!(k.find(&[1, 0, 0]).is_none());
    }

    #[test]
    fn a_state_too_big_to_keep_keeps_what_fits() {
        let mut k = Kept::new(100_000);
        k.turn();
        for n in 0..1000 {
            k.keep(vec![1, n], face(250), false);
        }
        assert!(k.bytes <= k.limit && k.bytes > k.limit / 2);
        assert!(k.find(&[1, 0]).is_some() && k.find(&[1, 999]).is_none());
        k.turn();
        k.keep(vec![1, 999], face(250), false);
        assert!(k.find(&[1, 999]).is_some());
    }

    #[test]
    fn a_spare_face_pushes_nothing_out() {
        let mut k = Kept::new(100_000);
        k.turn();
        for n in 0..50 {
            k.keep(vec![1, n], face(250), false);
        }
        k.turn();
        for n in 50..200 {
            k.keep(vec![1, n], face(250), true);
        }
        assert!(k.full && k.bytes <= k.limit);
        assert!(k.find(&[1, 0]).is_some() && k.find(&[1, 50]).is_some() && k.find(&[1, 199]).is_none());
    }

    #[test]
    fn closing_a_file_drops_only_its_faces() {
        let mut k = Kept::new(100_000);
        k.turn();
        k.keep(vec![1, 7], face(10), false);
        k.keep(vec![2, 7], None, false);
        k.forget(1);
        assert!(k.find(&[1, 7]).is_none() && k.find(&[2, 7]).is_some());
        k.forget(2);
        assert_eq!(k.bytes, 0);
    }
}

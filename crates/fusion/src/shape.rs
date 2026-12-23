//! A body's exact shape written out as numbers, for exporting it: its
//! vertices, the curve each edge runs along, and the surface each face lies
//! on with the edges round it. Nothing is meshed. src/kernels/fusion.js
//! reads it back.
//!
//! In order: 1 and the body's transform (x, y, z, t and scale) or 0; how many
//! vertices, and each one's place; how many edges, and each one's two
//! vertices, where its run of the curve starts and ends, and the curve; how
//! many shells, and for each which lump it is in and its faces, each with
//! whether it faces against its surface, the surface, and its loops of edges,
//! each with whether the loop runs against it. A curve or a surface is a kind,
//! how many numbers follow, and those; kind 0 is one that can't be told.

use crate::jobs::Recipe;
use crate::*;

/// Vertices or edges, by their place in the file, in the order first met.
#[derive(Default)]
struct Listed {
    index: HashMap<u64, usize>,
    count: usize,
    numbers: Vec<f64>,
}

impl Listed {
    fn find(&self, k: f64) -> Option<usize> {
        self.index.get(&(k + 0.0).to_bits()).copied()
    }
    fn add(&mut self, k: f64, numbers: impl IntoIterator<Item = f64>) -> usize {
        self.numbers.extend(numbers);
        self.index.insert((k + 0.0).to_bits(), self.count);
        self.count += 1;
        self.count - 1
    }
}

fn put(out: &mut Vec<f64>, kind: f64, numbers: &[f64]) {
    out.extend([kind, numbers.len() as f64]);
    out.extend(numbers);
}

fn put_helix(h: &Helix) -> Vec<f64> {
    let mut n: Vec<f64> = [h.centre, h.major, h.minor, h.pitch, h.axis].concat();
    n.push(h.taper);
    n
}

impl Sab {
    /// The `k`-th of the bodies that bodies(number) gives, or None for one
    /// with nothing to it.
    pub fn shape(&mut self, number: Option<f64>, k: usize) -> R<Option<Vec<f64>>> {
        let (indices, _) = self.body_indices(number)?;
        let view = View { number };
        let Some(&index) = indices.get(k) else { return Ok(None) };
        let index = index as f64;
        let mut out = Vec::new();
        match self.body_transform(&view, index)? {
            None => out.push(0.0),
            Some(m) => {
                out.push(1.0);
                for row in [m.x, m.y, m.z, m.t] {
                    out.extend(need(row)?);
                }
                out.push(m.scale);
            }
        }
        let mut vertices = Listed::default();
        let mut edges = Listed::default();
        let mut shells: Vec<f64> = Vec::new();
        let mut count = 0.0;
        for (lump, faces) in self.body_shells(&view, index)? {
            shells.extend([lump as f64, faces.len() as f64]);
            for face in faces {
                self.shape_face(&view, face, &mut vertices, &mut edges, &mut shells)?;
            }
            count += 1.0;
        }
        if count == 0.0 {
            return Ok(None);
        }
        out.push(vertices.count as f64);
        out.extend(vertices.numbers);
        out.push(edges.count as f64);
        out.extend(edges.numbers);
        out.push(count);
        out.extend(shells);
        Ok(Some(out))
    }

    fn shape_face(&self, view: &View, face: f64, vertices: &mut Listed, edges: &mut Listed, out: &mut Vec<f64>) -> R<()> {
        let face = self.need(view, Some(face))?;
        let fp = self.values(view, &face, P);
        out.push(self.first_true(&face) as u8 as f64);
        match self.rec(view, fp.get(6).copied()) {
            Some(rec) => self.shape_surface(view, &rec, out)?,
            None => put(out, 0.0, &[]),
        }
        let at = out.len();
        out.push(0.0);
        let mut lp = fp.get(3).copied();
        let mut guard = 0;
        while let Some(l) = lp.filter(|&x| x >= 0.0) {
            guard += 1;
            if guard > 10000 {
                return Err(Thrown);
            }
            let loop_rec = self.need(view, Some(l))?;
            let ptrs = self.values(view, &loop_rec, P);
            let ring = self.shape_loop(view, ptrs.get(3).copied(), vertices, edges)?;
            out[at] += 1.0;
            out.push(ring.len() as f64 / 2.0);
            out.extend(ring);
            lp = ptrs.get(2).copied();
        }
        Ok(())
    }

    /// A loop's edges, two numbers each.
    fn shape_loop(&self, view: &View, first: Option<f64>, vertices: &mut Listed, edges: &mut Listed) -> R<Vec<f64>> {
        let mut ring = Vec::new();
        let mut coedge = first;
        while let Some(c) = coedge.filter(|&x| x >= 0.0) {
            if ring.len() > 200000 {
                return Err(Thrown);
            }
            let co = self.need(view, Some(c))?;
            let cp = self.values(view, &co, P);
            let edge = cp.get(5).copied().ok_or(Thrown)?;
            let at = match edges.find(edge) {
                Some(at) => at,
                None => self.shape_edge(view, edge, vertices, edges)?,
            };
            ring.extend([at as f64, self.first_true(&co) as u8 as f64]);
            coedge = cp.get(2).copied();
            if coedge == first {
                break;
            }
        }
        Ok(ring)
    }

    fn shape_edge(&self, view: &View, index: f64, vertices: &mut Listed, edges: &mut Listed) -> R<usize> {
        let edge = self.need(view, Some(index))?;
        let ptrs = self.values(view, &edge, P);
        let (start, end, run) = self.edge_run(view, &edge)?.ok_or(Thrown)?;
        let mut numbers = Vec::new();
        for (k, place) in [(2, start), (3, end)] {
            let vertex = ptrs.get(k).copied().ok_or(Thrown)?;
            let at = vertices.find(vertex).unwrap_or_else(|| vertices.add(vertex, place));
            numbers.push(at as f64);
        }
        let mut curve = Vec::new();
        let (from, to) = match run {
            Some((Curve::Ellipse { centre, major, minor }, from, to)) => {
                put(&mut curve, 2.0, &[centre, major, minor].concat());
                (from, to)
            }
            Some((Curve::Spline(s), from, to)) => {
                let mut n = vec![s.degree, s.knots.len() as f64];
                n.extend(&s.knots);
                for (p, &w) in s.points.iter().zip(&s.weights) {
                    n.extend([p[0], p[1], p[2], w]);
                }
                put(&mut curve, 3.0, &n);
                (from, to)
            }
            Some((Curve::Helix(h), from, to)) => {
                put(&mut curve, 4.0, &put_helix(&h));
                (from, to)
            }
            None => {
                // A line, or no curve at all: a point, such as a cone's tip.
                let rec = ptrs.get(5).filter(|&&c| c >= 0.0).and_then(|&c| self.rec(view, Some(c)));
                let known = rec.map_or(ptrs.get(2) == ptrs.get(3), |rec| self.type_of(&rec) == b"straight-curve");
                put(&mut curve, if known { 1.0 } else { 0.0 }, &[]);
                (0.0, 1.0)
            }
        };
        numbers.extend([from, to]);
        numbers.extend(curve);
        Ok(edges.add(index, numbers))
    }

    fn shape_surface(&self, view: &View, rec: &Rec, out: &mut Vec<f64>) -> R<()> {
        // A cone's section as a share of its width: 1 for a round one.
        let ratio = self.values(view, rec, D).first().copied().unwrap_or(1.0);
        match self.surface_of(view, rec)? {
            Recipe::Plane(Some(point), Some(normal), _) => put(out, 1.0, &[point, normal].concat()),
            Recipe::Cone(Some(centre), Some(axis), Some(major), sine, cosine) => {
                let mut n = [centre, axis, major].concat();
                n.extend([sine, cosine, ratio]);
                put(out, 2.0, &n);
            }
            Recipe::Sphere(Some(centre), radius, ..) => put(out, 3.0, &[centre[0], centre[1], centre[2], radius]),
            Recipe::Torus(Some(centre), Some(axis), _, major, minor) => {
                let mut n = [centre, axis].concat();
                n.extend([major, minor]);
                put(out, 4.0, &n);
            }
            Recipe::Helix(h, away, along, _) => {
                let mut n = put_helix(&h);
                n.extend([away, along]);
                put(out, 5.0, &n);
            }
            // (A spline surface's record says first whether it is turned over.)
            Recipe::Spline(_, numbers, _) => {
                let mut n = vec![self.first_true(rec) as u8 as f64];
                n.extend(numbers);
                put(out, 6.0, &n);
            }
            _ => put(out, 0.0, &[]),
        }
        Ok(())
    }

    /// A body's shells: which lump each is in, and its faces.
    fn body_shells(&self, view: &View, index: f64) -> R<Vec<(usize, Vec<f64>)>> {
        let mut shells = Vec::new();
        let mut guard = 0u64;
        let mut step = || -> R<()> {
            guard += 1;
            if guard > 1200000 { Err(Thrown) } else { Ok(()) }
        };
        let body = self.need(view, Some(index))?;
        let mut lump = self.values(view, &body, P).get(2).copied();
        let mut lumps = 0;
        while lump.is_some_and(|x| x >= 0.0) {
            step()?;
            let lump_rec = self.need(view, lump)?;
            let mut shell = self.values(view, &lump_rec, P).get(3).copied();
            while shell.is_some_and(|x| x >= 0.0) {
                step()?;
                let shell_rec = self.need(view, shell)?;
                let mut faces = Vec::new();
                let mut face = self.values(view, &shell_rec, P).get(4).copied();
                while let Some(f) = face.filter(|&x| x >= 0.0) {
                    step()?;
                    faces.push(f);
                    face = self.values(view, &self.need(view, Some(f))?, P).get(2).copied();
                }
                if !faces.is_empty() {
                    shells.push((lumps, faces));
                }
                shell = self.values(view, &shell_rec, P).get(2).copied();
            }
            lumps += 1;
            lump = self.values(view, &lump_rec, P).get(2).copied();
        }
        Ok(shells)
    }
}

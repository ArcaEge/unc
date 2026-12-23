// Writes a STEP file (AP214): a product for each part, in an assembly where
// there are several, with its bodies as solids. A body whose exact shape is
// known has its true surfaces and curves; one that only has triangles is made
// of flat faces.

import { facets } from './facets.js';
import { around, helixCurve, helixPoint, helixSurface, ovalSurface, pinchedSurface, splinePoint, sweptSurface } from './splines.js';
import { cross, dot, length, scale as scaled, unit } from '../core/vectors.js';

// Lengths are in centimetres here, and in millimetres in the file.
const MM = 10;
// How closely edges and faces meet, in millimetres.
const NEAR = 0.001;

const real = (x) => {
    if (!Number.isFinite(x)) throw new Error('a number is missing');
    let text = String(Number(x.toPrecision(15))).replace('e', 'E');
    if (!text.includes('.')) text = text.includes('E') ? text.replace('E', '.E') : `${text}.`;
    return text === '-0.' ? '0.' : text;
};
const list = (items) => `(${items.join(',')})`;
const flag = (value) => (value ? '.T.' : '.F.');
// Text outside ASCII is written as its UTF-16 codes.
export const text = (value) => `'${String(value ?? '').replace(/\\/g, '\\\\').replace(/'/g, "''").replace(/[^\x20-\x7e]+/g, (run) => `\\X2\\${Array.from({ length: run.length }, (_, k) => run.charCodeAt(k).toString(16).toUpperCase().padStart(4, '0')).join('')}\\X0\\`)}'`;

// Gives the file in pieces. `parts` are { name, bodies }, each body { name,
// color, shape, triangles } with the shape as kernel-shape.js gives it, or
// null. `onBody` hears of each before it is written, and can be waited for.
export async function writeStep(parts, { name = 'Design', date = new Date(), onBody = () => {} } = {}) {
    const pieces = [];
    let lines = [];
    let count = 0;
    const add = (entity) => {
        lines.push(`#${++count}=${entity};\n`);
        if (lines.length > 20000) { pieces.push(lines.join('')); lines = []; }
        return `#${count}`;
    };
    pieces.push(`ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('A design'),'2;1');\nFILE_NAME(${text(`${name}.step`)},'${date.toISOString().slice(0, 19)}',(''),(''),'unc','unc','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));\nENDSEC;\nDATA;\n`);
    const app = add("APPLICATION_CONTEXT('core data for automotive mechanical design processes')");
    add(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${app})`);
    const productContext = add(`PRODUCT_CONTEXT('',${app},'mechanical')`);
    const designContext = add(`PRODUCT_DEFINITION_CONTEXT('part definition',${app},'design')`);
    const mm = add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
    const radian = add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))');
    const steradian = add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())');
    const near = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(${real(NEAR)}),${mm},'distance_accuracy_value','')`);
    const context = add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${near}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${mm},${radian},${steradian}))REPRESENTATION_CONTEXT('',''))`);

    const g = geometry(add);
    const origin = g.axes([0, 0, 0], [0, 0, 1], [1, 0, 0]);
    const styled = [];
    const colours = new Map();
    const paint = (item, color) => {
        if (!color) return;
        const rgb = list(['', ...Array.from(color).slice(0, 3).map((v) => real(Math.min(1, Math.max(0, v))))]).replace('(,', "('',");
        if (!colours.has(rgb)) {
            const colour = add(`COLOUR_RGB${rgb}`);
            const fill = add(`SURFACE_STYLE_FILL_AREA(${add(`FILL_AREA_STYLE('',(${add(`FILL_AREA_STYLE_COLOUR('',${colour})`)}))`)})`);
            colours.set(rgb, add(`PRESENTATION_STYLE_ASSIGNMENT((${add(`SURFACE_STYLE_USAGE(.BOTH.,${add(`SURFACE_SIDE_STYLE('',(${fill}))`)})`)}))`));
        }
        styled.push(add(`STYLED_ITEM('',(${colours.get(rgb)}),${item})`));
    };

    // A product, with its shape made of `items`.
    const products = [];
    const product = (label, kind, items) => {
        const one = add(`PRODUCT(${text(label)},${text(label)},'',(${productContext}))`);
        products.push(one);
        const definition = add(`PRODUCT_DEFINITION('design','',${add(`PRODUCT_DEFINITION_FORMATION('','',${one})`)},${designContext})`);
        const shape = add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`);
        const representation = add(`${kind}(${text(label)},${list([origin, ...items])},${context})`);
        add(`SHAPE_DEFINITION_REPRESENTATION(${shape},${representation})`);
        return { definition, representation };
    };

    // Which bodies had to be made of flat faces.
    const flat = [];
    const made = [];
    for (const part of parts) {
        const solids = [];
        const sheets = [];
        for (const body of part.bodies) {
            await onBody(body);
            let found = null;
            if (body.shape) {
                // (One that can't be written is made of flat faces.)
                try { found = g.exact(body.shape, body.name); } catch { found = null; }
            }
            if (!found) {
                found = g.flat(facets(body.triangles), body.name);
                flat.push(body);
            }
            for (const item of [...found.solids, ...found.sheets]) paint(item, body.color);
            solids.push(...found.solids);
            sheets.push(...found.sheets);
        }
        if (!solids.length && !sheets.length) continue;
        const kind = !sheets.length ? 'ADVANCED_BREP_SHAPE_REPRESENTATION' : solids.length ? 'SHAPE_REPRESENTATION' : 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION';
        made.push({ name: part.name, ...product(part.name, kind, [...solids, ...sheets]) });
    }
    if (!made.length) throw new Error('there is nothing to write');
    if (made.length > 1) {
        const places = made.map(() => g.axes([0, 0, 0], [0, 0, 1], [1, 0, 0]));
        const whole = product(name, 'SHAPE_REPRESENTATION', places);
        made.forEach((part, k) => {
            const use = add(`NEXT_ASSEMBLY_USAGE_OCCURRENCE('${k + 1}',${text(part.name)},'',${whole.definition},${part.definition},$)`);
            const moved = add(`ITEM_DEFINED_TRANSFORMATION('','',${origin},${places[k]})`);
            const link = add(`(REPRESENTATION_RELATIONSHIP('','',${part.representation},${whole.representation})REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(${moved})SHAPE_REPRESENTATION_RELATIONSHIP())`);
            add(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(${link},${add(`PRODUCT_DEFINITION_SHAPE('','',${use})`)})`);
        });
    }
    add(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,${list(products)})`);
    if (styled.length) add(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',${list(styled)},${context})`);
    pieces.push(lines.join(''), 'ENDSEC;\nEND-ISO-10303-21;\n');
    return { pieces, flat };
}

// Writes shapes, in entities that `add` numbers.
function geometry(add) {
    const point = (p) => add(`CARTESIAN_POINT('',${list([p[0], p[1], p[2]].map((x) => real(x * MM)))})`);
    const direction = (v) => add(`DIRECTION('',${list(unit(v).map(real))})`);
    const vector = (v) => add(`VECTOR('',${direction(v)},1.)`);
    // `x` is made square to `z`.
    const axes = (at, z, x) => {
        const n = unit(z);
        let across = x ? x.map((v, k) => v - n[k] * dot(x, n)) : [0, 0, 0];
        if (length(across) < 1e-9 * (x ? length(x) : 1) || !x) across = cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
        return add(`AXIS2_PLACEMENT_3D('',${point(at)},${direction(n)},${direction(across)})`);
    };
    // A knot vector as the knots there are and how many times each comes.
    const knotted = (knots) => {
        const values = [];
        const times = [];
        for (const knot of knots) {
            if (values.length && knot === values[values.length - 1]) times[times.length - 1]++;
            else { values.push(knot); times.push(1); }
        }
        return [list(times), list(values.map(real))];
    };
    const even = (weights) => weights.every((w) => Math.abs(w - weights[0]) < 1e-12);
    const splineCurve = ({ degree, knots, points }) => {
        const places = list(points.map(point));
        const [times, values] = knotted(knots);
        const weights = points.map((p) => p[3]);
        if (even(weights)) return add(`B_SPLINE_CURVE_WITH_KNOTS('',${degree},${places},.UNSPECIFIED.,.F.,.F.,${times},${values},.UNSPECIFIED.)`);
        return add(`(BOUNDED_CURVE()B_SPLINE_CURVE(${degree},${places},.UNSPECIFIED.,.F.,.F.)B_SPLINE_CURVE_WITH_KNOTS(${times},${values},.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE(${list(weights.map(real))})REPRESENTATION_ITEM(''))`);
    };
    const splineSurface = ({ degrees, knots, points }) => {
        const places = list(points.map((column) => list(column.map(point))));
        const [u, v] = knots.map(knotted);
        if (even(points.flat().map((p) => p[3]))) return add(`B_SPLINE_SURFACE_WITH_KNOTS('',${degrees[0]},${degrees[1]},${places},.UNSPECIFIED.,.F.,.F.,.F.,${u[0]},${v[0]},${u[1]},${v[1]},.UNSPECIFIED.)`);
        const weights = list(points.map((column) => list(column.map((p) => real(p[3])))));
        return add(`(BOUNDED_SURFACE()B_SPLINE_SURFACE(${degrees[0]},${degrees[1]},${places},.UNSPECIFIED.,.F.,.F.,.F.)B_SPLINE_SURFACE_WITH_KNOTS(${u[0]},${v[0]},${u[1]},${v[1]},.UNSPECIFIED.)GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_SURFACE(${weights})REPRESENTATION_ITEM('')SURFACE())`);
    };

    const ellipse = ({ centre, major, minor }) => {
        const [r, s] = [length(major), length(minor)];
        const normal = cross(major, minor);
        if (Math.abs(r - s) < 1e-9 * r) return add(`CIRCLE('',${axes(centre, normal, major)},${real(r * MM)})`);
        return r > s
            ? add(`ELLIPSE('',${axes(centre, normal, major)},${real(r * MM)},${real(s * MM)})`)
            : add(`ELLIPSE('',${axes(centre, normal, minor)},${real(s * MM)},${real(r * MM)})`);
    };
    // The run of a curve that an edge takes, and all of one that a surface is
    // made from.
    const curveOf = (curve, a, b, from, to) => {
        if (curve.kind === 'line') return add(`LINE('',${point(a)},${vector(b.map((v, k) => v - a[k]))})`);
        if (curve.kind === 'ellipse') return ellipse(curve);
        const [lo, hi] = from < to ? [from, to] : [to, from];
        const spline = curve.kind === 'helix' ? helixCurve(curve, lo, hi) : around(curve, lo, hi);
        // Its ends are where the edge's are, or it was misread.
        const [first, last] = from < to ? [a, b] : [b, a];
        const ends = [[spline.points[0], first], [spline.points[spline.points.length - 1], last]];
        if (ends.some(([p, q]) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) > 0.02)) throw new Error("an edge's curve misses its ends");
        return splineCurve(spline);
    };

    const wholeCurve = (curve) => {
        if (curve.kind === 'line') return add(`LINE('',${point(curve.point)},${vector(curve.direction)})`);
        return curve.kind === 'ellipse' ? ellipse(curve) : splineCurve(curve);
    };

    // A surface, and whether its normal is the other way from the one the
    // file it comes from gives it.
    const surfaceOf = (surface, rings) => {
        const { kind } = surface;
        if (kind === 'plane') return [add(`PLANE('',${axes(surface.point, surface.normal)})`), false];
        if (kind === 'cone') {
            const { centre, axis, major, sine, cosine, ratio } = surface;
            const inside = cosine < 0;
            if (Math.abs(ratio - 1) > 1e-9) return [splineSurface(ovalSurface(surface, rings().flat())), inside];
            const slope = sine / cosine;
            const radius = real(length(major) * MM);
            if (Math.abs(slope) < 1e-12) return [add(`CYLINDRICAL_SURFACE('',${axes(centre, axis, major)},${radius})`), inside];
            return [add(`CONICAL_SURFACE('',${axes(centre, slope < 0 ? scaled(axis, -1) : axis, major)},${radius},${real(Math.atan(Math.abs(slope)))})`), inside];
        }
        if (kind === 'sphere') return [add(`SPHERICAL_SURFACE('',${axes(surface.centre, [0, 0, 1], [1, 0, 0])},${real(Math.abs(surface.radius) * MM)})`), surface.radius < 0];
        if (kind === 'torus') {
            const { centre, axis, major, minor } = surface;
            // One whose tube reaches its axis crosses itself there, and is
            // only read right as the part of it that is meant.
            if (Math.abs(major) < Math.abs(minor)) return [splineSurface(pinchedSurface(surface)), minor < 0];
            return [add(`TOROIDAL_SURFACE('',${axes(centre, axis, surface.across)},${real(Math.abs(major) * MM)},${real(Math.abs(minor) * MM)})`), minor < 0];
        }
        if (kind === 'spline') return [splineSurface(surface), surface.turned];
        if (kind === 'swept' && surface.curve.kind === 'spline') return [splineSurface(sweptSurface(surface, rings().flat())), Boolean(surface.turned)];
        if (kind === 'swept') return [add(`SURFACE_OF_LINEAR_EXTRUSION('',${wholeCurve(surface.curve)},${vector(surface.along)})`), Boolean(surface.turned)];
        if (kind === 'spun') return [add(`SURFACE_OF_REVOLUTION('',${wholeCurve(surface.curve)},${add(`AXIS1_PLACEMENT('',${point(surface.point)},${direction(surface.axis)})`)})`), Boolean(surface.turned)];
        if (kind === 'offset') {
            const [under, other] = surfaceOf(surface.under, rings);
            return [add(`OFFSET_SURFACE('',${under},${real(surface.distance * (other ? -1 : 1) * MM)},.F.)`), other];
        }
        // A helix's: which way it faces is told by its boundary.
        const { spline, facing } = helixSurface(surface, rings());
        return [splineSurface(spline), facing ? 'against' : 'along'];
    };

    const vertex = (p) => add(`VERTEX_POINT('',${point(p)})`);
    const solidOf = (lumps, label) => {
        const solids = [];
        const sheets = [];
        for (const shells of lumps) {
            const closed = shells.filter((shell) => shell.closed);
            for (const shell of shells) if (!shell.closed) sheets.push(add(`SHELL_BASED_SURFACE_MODEL(${text(label)},(${add(`OPEN_SHELL('',${list(shell.faces)})`)}))`));
            if (!closed.length) continue;
            const [outer, ...voids] = closed.map((shell) => add(`CLOSED_SHELL('',${list(shell.faces)})`));
            solids.push(voids.length
                ? add(`BREP_WITH_VOIDS(${text(label)},${outer},${list(voids.map((shell) => add(`ORIENTED_CLOSED_SHELL('',*,${shell},.T.)`)))})`)
                : add(`MANIFOLD_SOLID_BREP(${text(label)},${outer})`));
        }
        return { solids, sheets };
    };

    return {
        axes,
        // A body's own surfaces and curves. Throws where one can't be told,
        // before writing anything of it.
        exact(shape, label) {
            if (shape.edges.some((edge) => !edge.curve) || shape.shells.some((shell) => shell.faces.some((face) => !face.surface))) throw new Error('part of its shape is unknown');
            const vertices = shape.vertices.map(vertex);
            // An edge that is only a point, as at a cone's tip, isn't one here.
            const point0 = (edge) => edge.curve.kind === 'line' && edge.a === edge.b;
            const edges = shape.edges.map((edge) => (point0(edge) ? null : add(`EDGE_CURVE('',${vertices[edge.a]},${vertices[edge.b]},${curveOf(edge.curve, shape.vertices[edge.a], shape.vertices[edge.b], edge.from, edge.to)},${flag(edge.to >= edge.from)})`)));
            const lumps = new Map();
            for (const shell of shape.shells) {
                const used = new Map();
                const faces = shell.faces.map((face) => {
                    const rings = () => face.loops.map((loop) => loop.flatMap(({ edge, backwards }) => walk(shape, shape.edges[edge], backwards)));
                    const [surface, other] = surfaceOf(face.surface, rings);
                    const against = other === 'against' ? true : other === 'along' ? false : face.reversed !== other;
                    const bounds = face.loops.map((loop) => {
                        const drawn = loop.filter(({ edge }) => edges[edge]);
                        for (const { edge } of drawn) used.set(edge, (used.get(edge) || 0) + 1);
                        const ring = drawn.length
                            ? add(`EDGE_LOOP('',${list(drawn.map(({ edge, backwards }) => add(`ORIENTED_EDGE('',*,*,${edges[edge]},${flag(!backwards)})`)))})`)
                            : add(`VERTEX_LOOP('',${vertices[shape.edges[loop[0].edge].a]})`);
                        return add(`FACE_BOUND('',${ring},.T.)`);
                    });
                    // A whole ball or ring has no edges, only a point on it.
                    if (!bounds.length) bounds.push(add(`FACE_BOUND('',${add(`VERTEX_LOOP('',${vertex(onSurface(face.surface))})`)},.T.)`));
                    return add(`ADVANCED_FACE('',${list(bounds)},${surface},${flag(!against)})`);
                });
                if (!lumps.has(shell.lump)) lumps.set(shell.lump, []);
                lumps.get(shell.lump).push({ faces, closed: [...used.values()].every((times) => times % 2 === 0) });
            }
            return solidOf(lumps.values(), label);
        },
        // A body of flat faces, from facets().
        flat({ points, solids }, label) {
            const vertices = new Map();
            const vertexAt = (k) => { if (!vertices.has(k)) vertices.set(k, vertex(points[k])); return vertices.get(k); };
            const edges = new Map();
            const edgeAt = (a, b) => {
                const key = a < b ? `${a},${b}` : `${b},${a}`;
                if (!edges.has(key)) {
                    const [p, q] = a < b ? [a, b] : [b, a];
                    edges.set(key, add(`EDGE_CURVE('',${vertexAt(p)},${vertexAt(q)},${curveOf({ kind: 'line' }, points[p], points[q])},.T.)`));
                }
                return add(`ORIENTED_EDGE('',*,*,${edges.get(key)},${flag(a < b)})`);
            };
            return solidOf(solids.map((shells) => shells.map(({ closed, faces }) => ({
                closed,
                faces: faces.map(({ normal, loops }) => add(`ADVANCED_FACE('',${list(loops.map((loop, k) => add(`${k ? 'FACE_BOUND' : 'FACE_OUTER_BOUND'}('',${add(`EDGE_LOOP('',${list(loop.map((a, j) => edgeAt(a, loop[(j + 1) % loop.length])))})`)},.T.)`)))},${add(`PLANE('',${axes(points[loops[0][0]], normal)})`)},.T.)`)),
            }))), label);
        },
    };
}

const onSurface = ({ centre, axis, major, minor, radius, kind }) => {
    if (kind === 'sphere') return [centre[0], centre[1], centre[2] - Math.abs(radius)];
    const n = unit(axis);
    const out = unit(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
    return centre.map((v, k) => v + out[k] * (Math.abs(major) + Math.abs(minor)));
};

// Points along an edge, all but its last, in the way a loop takes it.
function walk({ vertices }, { a, b, curve, from, to }, backwards) {
    const steps = curve.kind === 'line' ? 1 : curve.kind === 'helix' ? Math.max(4, Math.ceil(Math.abs(to - from) * 4)) : 16;
    const at = (t) => {
        if (curve.kind === 'line') return vertices[a].map((v, k) => v + (vertices[b][k] - v) * t);
        const u = from + (to - from) * t;
        if (curve.kind === 'ellipse') return curve.centre.map((v, k) => v + curve.major[k] * Math.cos(u) + curve.minor[k] * Math.sin(u));
        if (curve.kind === 'helix') return helixPoint(curve, u);
        return splinePoint(curve, u);
    };
    return Array.from({ length: steps }, (_, k) => at(backwards ? 1 - k / steps : k / steps));
}

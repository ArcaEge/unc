// Stand-ins for a STEP file's shapes: triangles with a square corner. One of
// the sides at the corner is always as long, and the other's length says which
// shape it is for, so that a meshed one tells what it stands for, where it was
// placed and in what unit.

const SHORT = 100;
const FIRST = 200;
const STEP = 0.01;

const real = (x) => { const text = String(x); return text.includes('.') ? text : `${text}.`; };
const minus = (a, b) => a.map((x, k) => x - b[k]);
const length = (v) => Math.hypot(...v);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// The records of the stand-in for shape `which`, as text, and its face's
// number, to be put in a shell. `fresh()` gives a number no other record has.
// The face takes the number `given`, where there is one, so that what the
// file says of that face still has something to be about.
export function standIn(which, fresh, given = fresh()) {
    const records = [];
    const add = (text, id = fresh()) => { records.push(`#${id}=${text};`); return `#${id}`; };
    const far = Math.round((FIRST + which * STEP) * 100) / 100;
    const slant = Math.hypot(far, SHORT);
    const points = [[0, 0], [far, 0], [0, SHORT]].map((p) => add(`CARTESIAN_POINT('',(${p.map(real).join(',')},0.))`));
    const corners = points.map((p) => add(`VERTEX_POINT('',${p})`));
    const way = (x, y) => add(`DIRECTION('',(${real(x)},${real(y)},0.))`);
    const along = way(1, 0);
    const edges = [along, way(-far / slant, SHORT / slant), way(0, -1)].map((to, k) => {
        const line = add(`LINE('',${points[k]},${add(`VECTOR('',${to},1.)`)})`);
        return add(`ORIENTED_EDGE('',*,*,${add(`EDGE_CURVE('',${corners[k]},${corners[(k + 1) % 3]},${line},.T.)`)},.T.)`);
    });
    const bound = add(`FACE_OUTER_BOUND('',${add(`EDGE_LOOP('',(${edges.join(',')}))`)},.T.)`);
    const place = add(`AXIS2_PLACEMENT_3D('',${points[0]},${add("DIRECTION('',(0.,0.,1.))")},${along})`);
    add(`ADVANCED_FACE('',(${bound}),${add(`PLANE('',${place})`)},.T.)`, given);
    return { records, face: given };
}

// What a meshed shape (its corners and the way they face, 3 numbers each)
// stands in for: { which, matrix }, the matrix (3 rows of 4) being
// where a point in the file's unit ends up. Null where it is no stand-in.
export function standsFor(position, normal) {
    if (position.length !== 9) return null;
    const corners = [0, 3, 6].map((at) => [position[at], position[at + 1], position[at + 2]]);
    const sides = [[0, 1], [1, 2], [2, 0]].map(([a, b]) => ({ a, b, long: length(minus(corners[a], corners[b])) })).sort((one, two) => one.long - two.long);
    const [short, far, slant] = sides;
    const apex = [0, 1, 2].find((k) => k !== slant.a && k !== slant.b);
    const scale = short.long / SHORT;
    const nth = (far.long / scale - FIRST) / STEP;
    const which = Math.round(nth);
    if (!(scale > 0) || which < 0 || Math.abs(nth - which) > 1e-2) return null;
    if (Math.abs(Math.hypot(far.long, short.long) - slant.long) > 1e-7 * slant.long) return null;
    const at = corners[apex];
    const [x, y] = [[far, FIRST + which * STEP], [short, SHORT]].map(([{ a, b }, from]) => minus(corners[a === apex ? b : a], at).map((c) => c / from));
    // Its third axis is square to it, as long as the others, and on the side
    // that it faces: the other one than its corners say, once mirrored.
    const z = cross(x, y).map((c) => c / scale);
    const by = normal && dot(z, normal) < 0 ? -1 : 1;
    return { which, matrix: [0, 1, 2].flatMap((row) => [x[row], y[row], by * z[row], at[row]]) };
}

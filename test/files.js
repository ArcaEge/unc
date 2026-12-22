// Small files made up for the tests, so no real design is kept in the repo.

const text = (string) => new TextEncoder().encode(string);
const joined = (parts) => {
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) { out.set(part, at); at += part.length; }
    return out;
};

// A box's corners and its twelve triangles, facing out.
const CORNERS = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
const TRIANGLES = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
const corners = ([x, y, z]) => CORNERS.map((c) => [c[0] * x, c[1] * y, c[2] * z]);

// An x by y by z box, in the file's own units (mm for most).
export function stlBox(size) {
    const c = corners(size);
    const bytes = new Uint8Array(84 + 50 * TRIANGLES.length);
    const view = new DataView(bytes.buffer);
    view.setUint32(80, TRIANGLES.length, true);
    TRIANGLES.forEach((t, k) => t.forEach((i, j) => c[i].forEach((v, a) => view.setFloat32(84 + 50 * k + 12 + 12 * j + 4 * a, v, true))));
    return bytes;
}
export const objBox = (size, library = '') => text([
    library && `mtllib ${library}`, 'o Box', ...corners(size).map((c) => `v ${c.join(' ')}`), library && 'usemtl paint',
    ...TRIANGLES.map((t) => `f ${t.map((i) => i + 1).join(' ')}`), ''].filter((line) => line !== '').join('\n'));
export const mtl = () => text('newmtl paint\nKd 1 0 0\n');
export const plyBox = (size) => text(`ply\nformat ascii 1.0\nelement vertex 8\nproperty float x\nproperty float y\nproperty float z\nelement face 12\nproperty list uchar int vertex_indices\nend_header\n${corners(size).map((c) => c.join(' ')).join('\n')}\n${TRIANGLES.map((t) => `3 ${t.join(' ')}`).join('\n')}\n`);
export const threemfBox = (size) => zipOf({
    '3D/3dmodel.model': text(`<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" type="model" name="Box"><mesh><vertices>${corners(size).map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('')}</vertices><triangles>${TRIANGLES.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join('')}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`),
});
export const dxfCircle = (radius) => text(['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', '0', 'CIRCLE', '8', 'Cut', '10', '0', '20', '0', '40', String(radius), '0', 'ENDSEC', '0', 'EOF', ''].join('\n'));
export const gcodeSquare = () => text('G21\nG90\nM82\nG1 Z0.2 F300\nG1 X0 Y0\nG1 X10 Y0 E1\nG1 X10 Y10 E2\nG1 X0 Y10 E3\nG1 X0 Y0 E4\n');

// A glTF binary of the box, in metres.
export function glbBox(size) {
    const positions = Float32Array.from(corners(size).flat());
    const index = Uint16Array.from(TRIANGLES.flat());
    const bin = joined([new Uint8Array(positions.buffer), new Uint8Array(index.buffer)]);
    const json = JSON.stringify({
        asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: 'Box' }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 8, type: 'VEC3', min: [0, 0, 0], max: size }, { bufferView: 1, componentType: 5123, count: 36, type: 'SCALAR' }],
        bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 96 }, { buffer: 0, byteOffset: 96, byteLength: 72 }], buffers: [{ byteLength: bin.length }],
    });
    const padded = text(json.padEnd(Math.ceil(json.length / 4) * 4));
    const chunk = (type, data) => joined([new Uint8Array(Uint32Array.of(data.length, type).buffer), data]);
    const body = joined([chunk(0x4e4f534a, padded), chunk(0x004e4942, bin)]);
    return joined([new Uint8Array(Uint32Array.of(0x46546c67, 2, 12 + body.length).buffer), body]);
}

// A STEP file of the box: its faces as planes between straight edges.
export function stepBox(size) {
    const lines = [];
    const add = (line) => { lines.push(`#${lines.length + 1}=${line};`); return `#${lines.length}`; };
    const real = (v) => (Number.isInteger(v) ? `${v}.` : String(v));
    const point = (p) => add(`CARTESIAN_POINT('',(${p.map(real).join(',')}))`);
    const way = (d) => add(`DIRECTION('',(${d.map(real).join(',')}))`);
    const c = corners(size);
    const vertices = c.map((p) => add(`VERTEX_POINT('',${point(p)})`));
    const edges = new Map();
    const edge = (a, b) => {
        const key = [Math.min(a, b), Math.max(a, b)].join();
        if (!edges.has(key)) {
            const [p, q] = key.split(',').map(Number);
            const d = c[q].map((v, k) => Math.sign(v - c[p][k]));
            edges.set(key, add(`EDGE_CURVE('',${vertices[p]},${vertices[q]},${add(`LINE('',${point(c[p])},${add(`VECTOR('',${way(d)},1.)`)})`)},.T.)`));
        }
        return add(`ORIENTED_EDGE('',*,*,${edges.get(key)},${a < b ? '.T.' : '.F.'})`);
    };
    const face = (loop, normal, across) => add(`ADVANCED_FACE('',(${add(`FACE_BOUND('',${add(`EDGE_LOOP('',(${loop.map((a, k) => edge(a, loop[(k + 1) % 4])).join(',')}))`)},.T.)`)}),${add(`PLANE('',${add(`AXIS2_PLACEMENT_3D('',${point(c[loop[0]])},${way(normal)},${way(across)})`)})`)},.T.)`);
    const faces = [face([0, 3, 2, 1], [0, 0, -1], [1, 0, 0]), face([4, 5, 6, 7], [0, 0, 1], [1, 0, 0]), face([0, 1, 5, 4], [0, -1, 0], [1, 0, 0]),
        face([1, 2, 6, 5], [1, 0, 0], [0, 1, 0]), face([2, 3, 7, 6], [0, 1, 0], [1, 0, 0]), face([3, 0, 4, 7], [-1, 0, 0], [0, 1, 0])];
    const solid = add(`MANIFOLD_SOLID_BREP('Box',${add(`CLOSED_SHELL('',(${faces.join(',')}))`)})`);
    const mm = add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
    const rad = add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))');
    const sr = add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())');
    const near = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),${mm},'','')`);
    const context = add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${near}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${mm},${rad},${sr}))REPRESENTATION_CONTEXT('',''))`);
    const shape = add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${solid}),${context})`);
    const app = add("APPLICATION_CONTEXT('automotive design')");
    const product = add(`PRODUCT('Box','Box','',(${add(`PRODUCT_CONTEXT('',${app},'mechanical')`)}))`);
    const definition = add(`PRODUCT_DEFINITION('','',${add(`PRODUCT_DEFINITION_FORMATION('','',${product})`)},${add(`PRODUCT_DEFINITION_CONTEXT('part definition',${app},'design')`)})`);
    add(`SHAPE_DEFINITION_REPRESENTATION(${add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)},${shape})`);
    return text(`ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('box.step','2020-01-01T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));\nENDSEC;\nDATA;\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`);
}

// An archive with its files stored as they are.
export function zipOf(files) {
    const parts = [];
    const central = [];
    let at = 0;
    for (const [name, data] of Object.entries(files)) {
        const path = text(name);
        const head = new Uint8Array(30);
        const view = new DataView(head.buffer);
        view.setUint32(0, 0x04034b50, true);
        view.setUint32(18, data.length, true);
        view.setUint32(22, data.length, true);
        view.setUint16(26, path.length, true);
        const entry = new Uint8Array(46);
        const about = new DataView(entry.buffer);
        about.setUint32(0, 0x02014b50, true);
        about.setUint32(20, data.length, true);
        about.setUint32(24, data.length, true);
        about.setUint16(28, path.length, true);
        about.setUint32(42, at, true);
        parts.push(head, path, data);
        central.push(entry, path);
        at += head.length + path.length + data.length;
    }
    const list = joined(central);
    const end = new Uint8Array(22);
    const view = new DataView(end.buffer);
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(8, Object.keys(files).length, true);
    view.setUint16(10, Object.keys(files).length, true);
    view.setUint32(12, list.length, true);
    view.setUint32(16, at, true);
    return joined([...parts, list, end]);
}

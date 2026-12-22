// Which file holds an object's shape, and what it is made of.

import { FREECAD_MATERIALS } from './materials.js';
import { childOf, childrenOf } from './xml.js';

// A shape's material, as { name, density } (g/cm³; density may be null):
// FreeCAD 1.0 names one from its library by UUID (ShapeMaterial); older
// files keep the material's own card in a Material map. Null where the
// shape has FreeCAD's Default material or none.
export function materialOf(properties) {
    const uuid = childOf(properties.get('ShapeMaterial'), 'PropertyMaterial')?.attrs.uuid;
    const known = uuid && FREECAD_MATERIALS[uuid];
    if (known) return { name: known[0], density: known[1] };
    const card = new Map(childrenOf(childOf(properties.get('Material'), 'Map'), 'Item').map((item) => [item.attrs.key, item.attrs.value]));
    const name = card.get('Name') || card.get('CardName');
    if (!name || name === 'Default') return null;
    const match = /^([\d.eE+-]+)\s*(kg\/m\^3|g\/cm\^3|kg\/mm\^3)?/.exec(card.get('Density') || '');
    const scale = { 'kg/m^3': 1e-3, 'g/cm^3': 1, 'kg/mm^3': 1e6 }[match?.[2] || 'kg/m^3'];
    const density = match ? Number(match[1]) * scale : NaN;
    return { name, density: Number.isFinite(density) && density > 0 ? density : null };
}

export const ORIGIN_TYPES = /^App::(Origin|Line|Plane|Point)$|^PartDesign::(Plane|Line|Point|CoordinateSystem)$/;
export const isSketch = (type) => /^Sketcher::SketchObject/.test(type);
// 2D objects that aren't sketches (Draft shapes, ShapeStrings) go with the
// sketches: they are outlines, not bodies.
export const isFlat = (type) => isSketch(type) || /Part2DObject|^Part::Part2D/.test(type);
// Containers that place what they hold: FreeCAD's parts, and assemblies.
export const isContainer = (type) => /^(App::Part|Assembly::AssemblyObject)/.test(type);

export function shapeFile(property) {
    const part = childOf(property, 'Part');
    return part?.attrs.file || '';
}

// A mesh object (an imported STL or OBJ, or one made in the Mesh
// workbench) keeps its triangles in a file of its own: a magic number and
// version, 256 bytes of filler, the point and triangle counts, the points as
// three floats each and the triangles as three corners and three neighbours.
// The object's placement moves it; the points don't include it.
export function meshFile(property) {
    return childOf(property, 'Mesh')?.attrs.file || '';
}
export function readMeshKernel(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 272 || view.getUint32(0, true) !== 0xA0B0C0D0 || view.getUint32(4, true) !== 0x010000) {
        throw new Error('a mesh is in a form this preview can\'t read');
    }
    const points = view.getUint32(264, true);
    const facets = view.getUint32(268, true);
    if (272 + points * 12 + facets * 24 > bytes.length) throw new Error('a mesh is cut short');
    const position = new Float32Array(points * 3);
    for (let k = 0; k < points * 3; k++) position[k] = view.getFloat32(272 + k * 4, true);
    const index = new Uint32Array(facets * 3);
    const from = 272 + points * 12;
    for (let f = 0; f < facets; f++) {
        for (let c = 0; c < 3; c++) {
            const v = view.getUint32(from + f * 24 + c * 4, true);
            if (v >= points) throw new Error('a mesh refers to a point it lacks');
            index[f * 3 + c] = v;
        }
    }
    return { position, normal: null, index, faces: [] };
}

// The design in a .FCStd file. `mesh(bytes)` triangulates a BREP file and
// resolves to [{ position, normal, index, faces: [[first, last], ...] }].

// The colours a shape was shown with.

// FreeCAD packs a colour as 0xRRGGBBAA.
export const unpack = (packed) => [(packed >>> 24) & 255, (packed >>> 16) & 255, (packed >>> 8) & 255].map((v) => v / 255);

// A ShapeAppearance file (FreeCAD 1.0 on): a count, then per material its
// ambient, diffuse, specular and emissive colours, shininess, transparency
// and some strings. Only the diffuse colours are kept.
export function readMaterials(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = view.getUint32(0, true);
    const colours = [];
    let at = 4;
    for (let k = 0; k < count && at + 24 <= bytes.length; k++) {
        colours.push(unpack(view.getUint32(at + 4, true)));
        at += 24;
        // Image, image path and (from version 3) a UUID, each a length and bytes.
        for (let s = 0; s < 3 && at + 4 <= bytes.length; s++) at += 4 + view.getUint32(at, true);
    }
    return colours;
}

// A DiffuseColor file (before FreeCAD 1.0): a count, then a colour per face.
export function readColourList(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = view.getUint32(0, true);
    const colours = [];
    for (let k = 0; k < count && 4 + k * 4 + 4 <= bytes.length; k++) colours.push(unpack(view.getUint32(4 + k * 4, true)));
    return colours;
}

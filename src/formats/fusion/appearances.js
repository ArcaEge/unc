// Appearances and physical materials (the .protein assets in the file).

// Each appearance asset (a small zip in ProteinAssets.BlobParts) lists its
// records in AssetData/InstanceProperties.bin: a schema name, then the
// appearance id (with "_Post2015" on the current Prism record), and soon
// after, its colour as four doubles: red, green, blue (sRGB, 0 to 1) and an
// alpha of 1. The physical material's own appearance, used for anything
// without one, follows a "…_physmat_aspects:" name.
const latin1 = new TextDecoder('latin1');

function colourAfter(view, from) {
    for (let k = from; k + 32 <= Math.min(view.byteLength, from + 800); k++) {
        if (view.getFloat64(k + 24, true) !== 1) continue;
        const rgb = [0, 8, 16].map((o) => view.getFloat64(k + o, true));
        if (rgb.every((v) => v === 0 || (v >= 1e-4 && v <= 1)) && rgb.some((v) => v > 0)) return rgb;
    }
    return null;
}

export function readAppearances(properties, into) {
    const view = new DataView(properties.buffer, properties.byteOffset, properties.byteLength);
    const text = latin1.decode(properties);
    for (const match of text.matchAll(/(Prism\w*|Generic)Schema[\s\S]{4}([0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12})(_Post2015)?/g)) {
        const prism = match[1] !== 'Generic';
        const known = into.colours.get(match[2]);
        if (known && (known.prism || !prism)) continue;
        const rgb = colourAfter(view, match.index + match[0].length);
        if (rgb) into.colours.set(match[2], { rgb, prism });
    }
    const material = text.indexOf('_physmat_aspects:');
    if (material >= 0 && !into.material) into.material = colourAfter(view, material);
    // Which library appearance each record is: the record's string after
    // its id ends in that appearance's own id ("…:Prism-256"), or is it
    // ("Generic"). The physical material names its appearance the same way.
    const after = (at) => {
        if (at + 4 > view.byteLength) return null;
        const length = view.getUint32(at, true);
        if (!length || length > 200 || at + 4 + length > view.byteLength) return null;
        const value = text.slice(at + 4, at + 4 + length);
        return /^[\w:.-]+$/.test(value) ? value : null;
    };
    for (const match of text.matchAll(/(Prism\w*|Generic)Schema[\s\S]{4}([0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12})(?:_Post2015)?/g)) {
        const id = after(match.index + match[0].length)?.split(':').pop();
        if (id && (match[1] !== 'Generic' || !into.looks.has(match[2]))) into.looks.set(match[2], id);
    }
    const look = text.match(/[\w-]+_physmat_aspects:([\w-]+)/);
    if (look && !into.materialLook) into.materialLook = look[1];
    // A physical material's record, and its density (kg/m\u00b3): the
    // first value Fusion's materials could have, in the structural record.
    for (const match of text.matchAll(/PhysMatSchema[\s\S]{4}([0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12})/g)) into.physical.add(match[1]);
    // Its class in Autodesk's material classification ("...Metal.Ferrous.
    // Carbon Steel"). The material's own name isn't kept, only its library
    // id (PrismMaterial-018 is Fusion's Steel).
    for (const match of text.matchAll(/Autodesk\.Material Classifications\.([\w .-]+)/g)) into.classes.add(match[1].trim());
    for (const match of text.matchAll(/Structural\w*Schema/g)) {
        for (let k = match.index + match[0].length; k + 8 <= Math.min(view.byteLength, match.index + 500); k++) {
            const value = view.getFloat64(k, true);
            if (value >= 100 && value <= 25000 && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6) {
                into.densities.add(value);
                break;
            }
        }
    }
}

// Each library appearance's name, from the asset's
// AssetData/DefinitionIteratorProperties.bin: a schema name and a zero byte,
// the asset's id twice (u32 length, then ASCII), a count of categories and
// each one, then the name ("Steel - satin").
export function readAssetNames(definitions, into) {
    const view = new DataView(definitions.buffer, definitions.byteOffset, definitions.byteLength);
    const text = latin1.decode(definitions);
    const ascii = (at) => {
        if (at + 4 > view.byteLength) return null;
        const length = view.getUint32(at, true);
        if (!length || length > 200 || at + 4 + length > view.byteLength) return null;
        const value = text.slice(at + 4, at + 4 + length);
        return /^[\x20-\x7e]+$/.test(value) ? { value, end: at + 4 + length } : null;
    };
    for (const match of text.matchAll(/(Prism\w*|Generic)Schema\0/g)) {
        const id = ascii(match.index + match[0].length);
        const again = id && ascii(id.end);
        if (!again || again.value !== id.value) continue;
        const count = view.getUint32(again.end, true);
        if (count > 10) continue;
        let at = again.end + 4;
        for (let k = 0; k < count && at; k++) at = ascii(at)?.end;
        const name = at && ascii(at);
        if (name && !into.lookNames.has(id.value)) into.lookNames.set(id.value, name.value);
    }
}

// Gives each body a colour, or one per vertex when its faces differ.
export function paintBodies(components, appearances) {
    const colourOf = (id) => (id && appearances.colours.get(id)?.rgb) || null;
    const nameOf = (id) => (id && appearances.lookNames.get(appearances.looks.get(id))) || null;
    for (const body of components.flatMap((component) => component.bodies)) {
        body.appearanceName = nameOf(body.appearance) || appearances.lookNames.get(appearances.materialLook) || null;
        const fallback = colourOf(body.appearance) || appearances.material;
        const perFace = body.faceAppearances.map((id) => colourOf(id) || fallback);
        const same = perFace.every((rgb) => rgb === perFace[0]);
        if (same) {
            body.color = perFace[0] || null;
        } else {
            body.colors = new Float32Array(body.triangles.length);
            perFace.forEach((rgb, k) => {
                const from = body.faceStarts[k] * 9;
                const to = k + 1 < perFace.length ? body.faceStarts[k + 1] * 9 : body.colors.length;
                for (let v = from; v < to; v += 3) body.colors.set(rgb || [0.63, 0.63, 0.63], v);
            });
        }
        delete body.faceAppearances;
        delete body.appearance;
    }
}

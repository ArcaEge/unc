// Appearances and physical materials (the .protein assets in the file).

// Each appearance asset (a small zip in ProteinAssets.BlobParts) lists its
// records in AssetData/InstanceProperties.bin: a schema name, then the
// appearance id (with "_Post2015" on the current Prism record), and soon
// after, its colour as four doubles: red, green, blue (sRGB, 0 to 1) and an
// alpha of 1. The physical material's own appearance, used for anything
// without one, follows a "…_physmat_aspects:" name.
const latin1 = new TextDecoder('latin1');

// Both files of an asset are kept in blocks of 128 bytes, each after the number
// of the block that goes on from it (or -1) and how many bytes of it are used
// (and a flag on the first of a record). This is the records on their own, as a
// block can end in the middle of a number or a name.
const BLOCK = 128;
export function unblocked(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = (bytes.length - 16) / (BLOCK + 8);
    if (count < 1 || !Number.isInteger(count) || view.getUint32(0, true) !== BLOCK + 8) return bytes;
    const out = new Uint8Array(count * BLOCK);
    const read = new Uint8Array(count);
    let length = 0;
    for (let first = 0; first < count; first++) {
        for (let block = first; block >= 0 && block < count && !read[block];) {
            read[block] = 1;
            const at = 16 + block * (BLOCK + 8);
            const used = view.getUint32(at + 4, true) & 0xffff;
            if (used > BLOCK) return bytes;
            out.set(bytes.subarray(at + 8, at + 8 + used), length);
            length += used;
            block = view.getInt32(at, true);
        }
    }
    return out.slice(0, length);
}

function colourAfter(view, from) {
    for (let k = from; k + 32 <= Math.min(view.byteLength, from + 800); k++) {
        if (view.getFloat64(k + 24, true) !== 1) continue;
        const rgb = [0, 8, 16].map((o) => view.getFloat64(k + o, true));
        if (rgb.every((v) => v === 0 || (v >= 1e-4 && v <= 1)) && rgb.some((v) => v > 0)) return rgb;
    }
    return null;
}

// An appearance's colour and how see-through it is, 0 to 1, from its Generic
// record at `from`, for the two kinds whose current record doesn't lead with
// its colour: what one can see through, and what is from Autodesk's cloud
// library, where the colour's alpha is 0. Null for any other. The record's
// fields sit at fixed places before and after its light filter, which is white
// with an alpha of 1: a cutout of 1, a flag and the colour before it, and the
// transparency after. (One with a picture for any of them is laid out
// differently, and isn't read.)
function genericAt(view, from) {
    const at = (k) => (k + 8 <= view.byteLength ? view.getFloat64(k, true) : NaN);
    for (let k = from; k < from + 700; k++) {
        if (![0, 8, 16, 24].every((o) => at(k + o) === 1)) continue;
        const [clear, alpha] = [at(k + 45), at(k - 100)];
        const rgb = [-124, -116, -108].map((o) => at(k + o));
        if (k - 133 < from || at(k - 133) !== 1 || !(clear >= 0 && clear <= 1) || (!clear && alpha !== 0) || !rgb.every((v) => v >= 0 && v <= 1)) return null;
        return { clear, rgb };
    }
    return null;
}

export function readAppearances(file, into) {
    const properties = unblocked(file);
    const view = new DataView(properties.buffer, properties.byteOffset, properties.byteLength);
    const text = latin1.decode(properties);
    for (const match of text.matchAll(/(Prism\w*|Generic)Schema[\s\S]{4}([0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12})(_Post2015)?/g)) {
        const prism = match[1] !== 'Generic';
        const known = into.colours.get(match[2]);
        if (known && (known.prism || !prism)) continue;
        const rgb = colourAfter(view, match.index + match[0].length);
        if (rgb) into.colours.set(match[2], { rgb, prism });
    }
    // Every appearance has a Generic record beside its current one.
    for (const match of text.matchAll(/GenericSchema[\s\S]{4}([0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12})/g)) {
        const generic = genericAt(view, match.index + match[0].length);
        if (generic) into.colours.set(match[1], { ...generic, prism: true });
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
// each one, then the name ("Steel - satin"). One from Autodesk's cloud library has
// its name and its schema's in place of the ids, and its id only in the name of
// its picture ("cloud/thumbnail/1/Prism-168.jpg").
export function readAssetNames(file, into) {
    const definitions = unblocked(file);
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
        if (again?.value === `${match[1]}Schema`) {
            const picture = text.slice(again.end, again.end + 400).match(/cloud\/thumbnail\/[\w/]*?([\w-]+)\.\w+/);
            if (picture && !into.lookNames.has(picture[1])) into.lookNames.set(picture[1], id.value);
            continue;
        }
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
        // See-through only where every face is. Even clear glass shows a little.
        const clear = Math.min(...body.faceAppearances.map((id) => appearances.colours.get(colourOf(id) ? id : body.appearance)?.clear || 0));
        if (clear > 0 && clear <= 1) body.opacity = 1 - 0.7 * clear;
        delete body.faceAppearances;
        delete body.appearance;
    }
}

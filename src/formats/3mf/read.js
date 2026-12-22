// 3MF files (a slicer's or CAD program's print file).

import { unzipEntry } from '../../core/zip.js';
import { readModel3mf } from './model.js';

// Reads a 3MF (a slicer's or CAD program's print file): each build item as
// a body, placed, in its material's or filament's colour where the file
// says, and the picture the slicer saved. `entries` are the zip's (see
// listZip); `readGcode(buffer)` reads a plate's G-code.
export async function read3mfFile(entries, readGcode) {
    try {
        return await readModel3mf(entries, unzipEntry);
    } catch (error) {
        // A sliced plate exported on its own (Bambu Studio's and Orca's
        // .gcode.3mf) can hold the printer's G-code and no model: show what
        // it prints instead.
        const plates = [...entries.keys()].filter((name) => /^Metadata\/plate_\d+\.gcode$/i.test(name))
            .sort((x, y) => Number(/(\d+)\.gcode$/i.exec(x)[1]) - Number(/(\d+)\.gcode$/i.exec(y)[1]));
        if (!plates.length || !/no 3D model|no objects to print/.test(error.message)) throw error;
        const read = [];
        for (const name of plates) {
            const entry = entries.get(name);
            if (entry.size > 512 * 1048576) continue;
            const bytes = await unzipEntry(entry);
            try {
                read.push([Number(/(\d+)\.gcode$/i.exec(name)[1]), await readGcode(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))]);
            } catch { /* a plate with no printing moves is left out */ }
        }
        if (!read.length) throw error;
        // Every plate's G-code is in the printer's own coordinates, so the
        // plates are set side by side, 2 cm apart, rather than on top of
        // one another.
        let offset = 0;
        for (const [, plate] of read) {
            let low = Infinity; let high = -Infinity;
            for (const sketch of plate.components[0].sketches) {
                for (let k = 0; k < sketch.lines.length; k += 3) { low = Math.min(low, sketch.lines[k]); high = Math.max(high, sketch.lines[k]); }
            }
            if (!Number.isFinite(low)) continue;
            const shift = offset - low;
            if (shift && read.length > 1) for (const sketch of plate.components[0].sketches) for (let k = 0; k < sketch.lines.length; k += 3) sketch.lines[k] += shift;
            offset += high - low + 2;
        }
        const [[, first]] = read;
        let picture = null;
        const pictureEntry = entries.get(`Metadata/plate_${read[0][0]}.png`);
        try { picture = pictureEntry ? await unzipEntry(pictureEntry) : null; } catch { /* a nicety */ }
        return {
            ...first,
            picture,
            // One plate is the design itself; several are a component each.
            components: read.length === 1 ? first.components
                : [{ name: null, bodies: [], hidden: [], sketches: [] }, ...read.map(([n, plate]) => ({ ...plate.components[0], name: `Plate ${n}`, label: `Plate ${n}` }))],
            summary: read.length === 1 ? first.summary : null,
            // Each plate's own time and filament, when there are several.
            details: read.length === 1 ? first.details : [
                ...first.details.filter(([label]) => label === 'Sliced with'),
                ...read.flatMap(([n, plate]) => plate.details.filter(([label]) => label !== 'Sliced with')
                    .map(([label, value]) => [`Plate ${n} ${label.toLowerCase()}`, value])),
            ],
        };
    }
}

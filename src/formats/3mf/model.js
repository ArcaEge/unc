// The model in a 3MF: its objects, colours, plates and slicer details.

import { design, meshBody } from '../../core/bodies.js';
import { unescape } from '../../core/names.js';

// A slicer project's objects grouped by the plate they print on, when there
// is more than one plate; otherwise one list.
function byPlate(bodies, platesOf, plateNames) {
    const plates = [...new Set(platesOf.filter(Boolean))].sort((a, b) => a - b);
    const loose = bodies.filter((_, k) => !platesOf[k]);
    if (plates.length < 2) return design(bodies).components;
    return [
        { name: null, bodies: loose, sketches: [], hidden: [] },
        ...plates.map((plate) => ({
            name: `Plate ${plate}`,
            label: plateNames.get(plate) ? `Plate ${plate}: ${plateNames.get(plate)}` : `Plate ${plate}`,
            bodies: bodies.filter((_, k) => platesOf[k] === plate), sketches: [], hidden: [],
        })),
    ];
}

// Lengths in a 3MF's unit, in the viewer's centimetres.
const UNITS_3MF = { micron: 1e-4, millimeter: 0.1, centimeter: 1, inch: 2.54, foot: 30.48, meter: 100 };
const attrs = (text) => Object.fromEntries([...text.matchAll(/([\w:]+)="([^"]*)"/g)].map(([, k, v]) => [k, v]));
const hexColour = (value) => {
    const m = /^#?([0-9a-f]{6})/i.exec(value || '');
    return m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255) : null;
};
// A 3MF transform: 12 numbers, rows of a 4×3 that points multiply on the right.
const transformOf = (text) => {
    const m = (text || '').trim().split(/\s+/).map(Number);
    return m.length === 12 && m.every(Number.isFinite) ? m : null;
};
const IDENTITY_3MF = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
const compose = (a, b) => { // a then b
    const out = new Array(12);
    for (let r = 0; r < 4; r++) for (let c = 0; c < 3; c++) {
        out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c] + (r === 3 ? b[9 + c] : 0);
    }
    return out;
};

// Which filament a triangle is painted with in a multi-colour print (Bambu
// Studio's paint_color, PrusaSlicer's mmu_segmentation): the slicer's
// triangle-splitting code, read from its last hex digit back. A triangle
// split into smaller ones takes the filament most of its pieces use.
// 0 is the object's own filament.
function paintedFilament(code) {
    let at = code.length - 1;
    const nibble = () => (at >= 0 ? parseInt(code[at--], 16) : 0);
    const counts = new Map();
    const node = (depth) => {
        if (at < 0 || depth > 12) return;
        const bits = nibble();
        const split = bits & 3;
        if (!split) {
            let state = bits >> 2;
            if (state === 3) state = nibble() + 3;
            counts.set(state, (counts.get(state) || 0) + 1);
            return;
        }
        for (let k = 0; k <= split; k++) node(depth + 1);
    };
    node(0);
    let best = 0;
    let most = 0;
    for (const [state, n] of counts) if (n > most) { best = state; most = n; }
    return best;
}

export async function readModel3mf(entries, unzip) {
    const text = async (name) => {
        const entry = entries.get(name) || [...entries.entries()].find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
        // A page can't hold a model much past this as text.
        if (entry && entry.size > 256 * 1048576) throw new Error('its model is too large to preview here');
        return entry ? new TextDecoder().decode(await unzip(entry)) : null;
    };
    const rels = (await text('_rels/.rels')) || '';
    const rootPath = (/Target="\/?([^"]+)"[^>]*Type="[^"]*3dmodel"|Type="[^"]*3dmodel"[^>]*Target="\/?([^"]+)"/.exec(rels) || []).slice(1).find(Boolean) || '3D/3dmodel.model';
    const models = new Map(); // path -> { unit, objects, materials, build }
    const parse = (xml) => {
        const unit = UNITS_3MF[(attrs((/<model\b[^>]*>/.exec(xml) || [''])[0]).unit || 'millimeter').toLowerCase()] ?? 0.1;
        const materials = new Map();
        for (const [, head, body] of xml.matchAll(/<(?:\w+:)?basematerials\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?basematerials>/g)) {
            materials.set(attrs(head).id, [...body.matchAll(/<(?:\w+:)?base\b([^>]*)\/?>/g)].map(([, a]) => hexColour(attrs(a).displaycolor)));
        }
        for (const [, head, body] of xml.matchAll(/<(?:\w+:)?colorgroup\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?colorgroup>/g)) {
            materials.set(attrs(head).id, [...body.matchAll(/<(?:\w+:)?color\b([^>]*)\/?>/g)].map(([, a]) => hexColour(attrs(a).color)));
        }
        const objects = new Map();
        for (const [, head, body] of xml.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/g)) {
            const a = attrs(head);
            const object = { id: a.id, name: unescape(a.name || ''), pid: a.pid, pindex: a.pindex, mesh: null, components: [] };
            const mesh = /<mesh>([\s\S]*?)<\/mesh>/.exec(body);
            if (mesh) {
                const vertices = [];
                for (const [, v] of mesh[1].matchAll(/<vertex\b([^>]*?)\/?>/g)) {
                    const x = /\bx="([^"]*)"/.exec(v); const y = /\by="([^"]*)"/.exec(v); const z = /\bz="([^"]*)"/.exec(v);
                    vertices.push(+x?.[1] || 0, +y?.[1] || 0, +z?.[1] || 0);
                }
                // v1 v2 v3 in the order the spec writes them; any other
                // attributes (a property) are read only where present.
                const triangles = [];
                for (const [, v1, v2, v3, rest] of mesh[1].matchAll(/<triangle\s+v1="(\d+)"\s+v2="(\d+)"\s+v3="(\d+)"([^>]*?)\/?>/g)) {
                    if (!rest.trim()) { triangles.push({ v1, v2, v3 }); continue; }
                    const pid = /\bpid="(\d+)"/.exec(rest);
                    const p1 = /\bp1="(\d+)"/.exec(rest);
                    const paint = /\b(?:paint_color|slic3rpe:mmu_segmentation)="([0-9A-Fa-f]+)"/.exec(rest);
                    triangles.push({ v1, v2, v3, pid: pid?.[1], p1: p1?.[1], paint: paint?.[1] });
                }
                // Any triangle written another way sends the whole mesh down
                // the slower path, so none is dropped.
                let written = 0;
                for (let at = mesh[1].indexOf('<triangle'); at >= 0; at = mesh[1].indexOf('<triangle', at + 9)) {
                    // (not the <triangles> that holds them)
                    if (mesh[1][at + 9] !== 's') written++;
                }
                if (triangles.length < written) {
                    triangles.length = 0;
                    for (const [, t] of mesh[1].matchAll(/<triangle\b([^>]*?)\/?>/g)) {
                        const a = attrs(t);
                        triangles.push({ ...a, paint: a.paint_color || a['slic3rpe:mmu_segmentation'] });
                    }
                }
                object.mesh = { vertices, triangles };
            }
            for (const [, c] of body.matchAll(/<component\b([^>]*?)\/?>/g)) {
                const ca = attrs(c);
                object.components.push({ id: ca.objectid, path: (ca['p:path'] || '').replace(/^\//, ''), transform: transformOf(ca.transform) || IDENTITY_3MF });
            }
            objects.set(object.id, object);
        }
        const build = [...xml.matchAll(/<item\b([^>]*?)\/?>/g)].map(([, i]) => {
            const ia = attrs(i);
            return { id: ia.objectid, path: (ia['p:path'] || '').replace(/^\//, ''), transform: transformOf(ia.transform) || IDENTITY_3MF, printable: ia.printable !== '0' };
        });
        return { unit, objects, materials, build };
    };
    let application = null;
    const load = async (path) => {
        if (!models.has(path)) {
            const xml = await text(path);
            // Which program wrote it, from the root model's head (read here
            // so a large model isn't unpacked twice).
            if (path === rootPath && xml) {
                const head = xml.indexOf('<resources');
                application = /<metadata name="Application">([^<]*)<\/metadata>/i.exec(head > 0 ? xml.slice(0, head) : xml)?.[1] || null;
            }
            models.set(path, xml ? parse(xml) : null);
        }
        return models.get(path);
    };
    const root = await load(rootPath);
    if (!root) throw new Error("it has no 3D model in it");

    // A slicer's filament colours, by extruder: Bambu Studio and Orca keep
    // them in project_settings.config, PrusaSlicer in Slic3r_PE.config.
    let filaments = [];
    const project = await text('Metadata/project_settings.config');
    if (project) { try { filaments = (JSON.parse(project).filament_colour || []).map(hexColour); } catch { /* not JSON */ } }
    if (!filaments.length) {
        const prusa = await text('Metadata/Slic3r_PE.config');
        const line = prusa && /;\s*extruder_colour\s*=\s*(.*)/.exec(prusa);
        if (line) filaments = line[1].split(';').map(hexColour);
    }
    // Each object's extruder, and the slicer's own names for objects.
    const extruders = new Map();
    const names = new Map();
    // Bambu Studio and Orca mark an object's parts: modifiers, negative
    // volumes and support blockers or enforcers aren't printed as solid.
    const notPrinted = new Set();
    // Bambu Studio and Orca put each object copy on a numbered plate.
    const plateOf = new Map();
    const plateNames = new Map();
    for (const file of ['Metadata/model_settings.config', 'Metadata/Slic3r_PE_model.config']) {
        const xml = await text(file);
        if (!xml) continue;
        for (const [, body] of xml.matchAll(/<plate>([\s\S]*?)<\/plate>/g)) {
            const plate = /key="plater_id"\s+value="(\d+)"/.exec(body)?.[1];
            if (!plate) continue;
            plateNames.set(plate, /key="plater_name"\s+value="([^"]*)"/.exec(body)?.[1] || '');
            for (const [, instance] of body.matchAll(/<model_instance>([\s\S]*?)<\/model_instance>/g)) {
                const object = /key="object_id"\s+value="(\d+)"/.exec(instance)?.[1];
                const copy = /key="instance_id"\s+value="(\d+)"/.exec(instance)?.[1] || '0';
                if (object) plateOf.set(`${object}/${copy}`, plate);
            }
        }
        for (const [, head, body] of xml.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/g)) {
            const id = attrs(head).id;
            const extruder = /key="extruder"\s+value="(\d+)"/.exec(body);
            const name = /key="name"\s+value="([^"]*)"/.exec(body);
            if (extruder) extruders.set(id, Number(extruder[1]));
            if (name) names.set(id, name[1]);
            for (const [, part] of body.matchAll(/<part\b([^>]*)>/g)) {
                const pa = attrs(part);
                if (pa.subtype && pa.subtype !== 'normal_part') notPrinted.add(`${id}/${pa.id}`);
            }
        }
    }

    const bodies = [];
    const platesOf = [];
    const copies = new Map();
    let total = 0;
    for (const [k, item] of root.build.entries()) {
        // Which copy of its object this item is, as the plates count them.
        const copy = copies.get(item.id) || 0;
        copies.set(item.id, copy + 1);
        if (!item.printable && root.build.length > 1) continue;
        // An item may name an object in another model file (production
        // extension), as Bambu Studio's and some CAD programs' do.
        const home = item.path ? await load(item.path) : root;
        const top = home?.objects.get(item.id);
        if (!top) continue;
        const fallback = filaments[(extruders.get(item.id) || 1) - 1] || null;
        const positions = [];
        const colours = [];
        // Gathers an object's triangles, placed, following its components
        // (which may be in other model files of the package).
        const gather = async (model, object, transform, depth) => {
            if (!object || depth > 8) return;
            if (object.mesh) {
                const { vertices, triangles } = object.mesh;
                const s = model.unit;
                const own = object.pid !== undefined ? model.materials.get(object.pid)?.[Number(object.pindex) || 0] : null;
                for (const t of triangles) {
                    const corners = [t.v1, t.v2, t.v3].map(Number);
                    if (!corners.every((v) => v >= 0 && v * 3 + 2 < vertices.length)) continue;
                    for (const v of corners) {
                        const x = vertices[v * 3]; const y = vertices[v * 3 + 1]; const z = vertices[v * 3 + 2];
                        positions.push(
                            (x * transform[0] + y * transform[3] + z * transform[6] + transform[9]) * s,
                            (x * transform[1] + y * transform[4] + z * transform[7] + transform[10]) * s,
                            (x * transform[2] + y * transform[5] + z * transform[8] + transform[11]) * s,
                        );
                    }
                    const pid = t.pid ?? object.pid;
                    const painted = t.paint ? paintedFilament(t.paint) : 0;
                    const rgb = (painted && filaments[painted - 1])
                        || (pid !== undefined ? model.materials.get(pid)?.[Number(t.p1 ?? object.pindex) || 0] : null) || own || fallback;
                    colours.push(...(rgb || [0.63, 0.63, 0.63]));
                }
            }
            for (const component of object.components) {
                if (depth === 0 && notPrinted.has(`${item.id}/${component.id}`)) continue;
                const other = component.path ? await load(component.path) : model;
                if (other) await gather(other, other.objects.get(component.id), compose(component.transform, transform), depth + 1);
            }
        };
        await gather(home, top, item.transform, 0);
        if (!positions.length) continue;
        total += positions.length;
        if (total > 3e7) throw new Error('it is too large to preview here');
        const anyColour = colours.some((v, i) => v !== [0.63, 0.63, 0.63][i % 3]);
        bodies.push(meshBody(Float32Array.from(positions), names.get(item.id) || top.name || `Object ${k + 1}`, anyColour ? Float32Array.from(colours) : null));
        platesOf.push(plateOf.get(`${item.id}/${copy}`) || null);
    }
    if (!bodies.length) {
        // Say why, where the file says: models encrypted for one printer
        // (the 3MF secure content extension), or lattices of beams only.
        const relations = (await Promise.all([...entries.keys()].filter((name) => /\.rels$/i.test(name)).slice(0, 20).map((name) => text(name)))).join('');
        if (/encryptedfile/i.test(relations)) throw new Error("its model is encrypted, so this preview can't read it");
        const xml = (await text(rootPath)) || '';
        if (/<(?:\w+:)?beamlattice\b/.test(xml)) throw new Error("it's a lattice of beams, which this preview doesn't draw");
        throw new Error('it has no objects to print');
    }
    // The plate picture a slicer saves (Bambu: Metadata/plate_1.png).
    let picture = null;
    const pictureEntry = ['Metadata/plate_1.png', 'Metadata/thumbnail.png', 'Metadata/plate_1_small.png']
        .map((n) => entries.get(n)).find(Boolean);
    try { picture = pictureEntry ? await unzip(pictureEntry) : null; } catch { /* a nicety */ }

    const details = application ? [['Made with', application.trim()]] : [];
    // A sliced project (Bambu Studio's .gcode.3mf, or a project sliced
    // before saving) says how long each plate prints and what it uses.
    const slices = await text('Metadata/slice_info.config');
    const duration = (seconds) => {
        const minutes = Math.round(seconds / 60);
        return minutes >= 60 ? `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}` : `${minutes} min`;
    };
    let printing = 0;
    if (slices) {
        for (const [, plate] of slices.matchAll(/<plate>([\s\S]*?)<\/plate>/g)) {
            const meta = Object.fromEntries([...plate.matchAll(/<metadata key="(\w+)" value="([^"]*)"/g)].map(([, k, v]) => [k, v]));
            const label = `Plate ${meta.index || details.length}`;
            const seconds = Number(meta.prediction);
            const used = [...plate.matchAll(/<filament\b([^>]*)\/>/g)].map(([, f]) => attrs(f))
                .map((f) => `${Number(f.used_g || 0).toFixed(1)} g ${f.type || ''}`.trim());
            if (seconds > 0) {
                printing += seconds;
                details.push([`${label} print time`, duration(seconds)]);
            }
            if (used.length) details.push([`${label} filament`, used.join(', ')]);
            else if (Number(meta.weight) > 0) details.push([`${label} filament`, `${Number(meta.weight).toFixed(1)} g`]);
        }
    }
    // A sliced project's summary says how long it all takes to print.
    return { ...design(bodies), components: byPlate(bodies, platesOf, plateNames), picture, details, summary: printing ? `${duration(printing)} to print` : null };
}

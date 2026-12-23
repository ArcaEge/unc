// Reads a FreeCAD document (.FCStd) far enough to preview it: its bodies and
// sketches, and the feature tree, as the Fusion reader does for .f3d files
// (../fusion), and in the same shape, so one viewer draws both.
//
// A .FCStd is a zip. Document.xml lists every object with its properties,
// GuiDocument.xml how each was shown (visibility, colours), and each object's
// shape is a separate OpenCascade BREP file. Unlike a Fusion design, nothing
// in it is a display mesh: a BREP is exact geometry, so faces have to be
// triangulated, which takes OpenCascade itself (../../occt), passed in as
// `mesh(bytes)`. Edges and sketch curves are read from the BREP text here.
//
// FreeCAD works in millimetres and unc's designs are in centimetres, so every
// coordinate is divided by ten on the way out.

import { exactOf, giveExact } from '../../core/exact.js';
import { listZip, unzipEntry } from '../../core/zip.js';
import { bodyFrom } from '../../kernels/shared.js';
import { readBrepShape } from './brep-shape.js';
import { readBrepEdges } from './brep-text.js';
import { readColourList, readMaterials, unpack } from './colours.js';
import { FEATURES, Sheet, TITLE_OF, expressionsOf, generic, kindOfType, shapeString, sketchDimensions } from './features.js';
import { readJoints } from './joints.js';
import { IDENTITY, apply, applyAll, invert, multiply, rotateAll } from './matrices.js';
import { ORIGIN_TYPES, isContainer, isFlat, isSketch, materialOf, meshFile, readMeshKernel, shapeFile } from './shapes.js';
import { MM } from './units.js';
import { childOf, childrenOf, descend, flag, link, linkSubs, links, parseXml, placementMatrix, propertiesOf, text, valueOf } from './xml.js';

const utf8 = new TextDecoder();

// How many shapes are handed to the mesher at a time.
const AHEAD = 8;

// `sibling(name)`, where given, fetches another file beside this one (in the
// same archive), so links into other documents (Assembly4's parts, say) can
// be drawn; `depth` keeps that from going round in circles.
export async function readFreeCADFile(buffer, mesh, { status = () => {}, hiddenLimit = 8 * 1048576, sibling = null, depth = 0 } = {}) {
    const bytes = new Uint8Array(buffer);
    const entries = listZip(bytes);
    const documentEntry = entries.get('Document.xml');
    if (!documentEntry) throw new Error('not a FreeCAD document');
    const read = async (name) => {
        const entry = entries.get(name);
        return entry ? unzipEntry(entry) : null;
    };
    const documentXml = parseXml(utf8.decode(await read('Document.xml')));
    const guiBytes = await read('GuiDocument.xml');
    const guiXml = guiBytes ? parseXml(utf8.decode(guiBytes)) : null;

    const doc = childOf(documentXml, 'Document');
    const docProperties = propertiesOf(doc);
    const types = new Map();
    for (const object of childrenOf(childOf(doc, 'Objects'), 'Object')) types.set(object.attrs.name, object.attrs.type);
    const order = [...types.keys()];
    const objects = new Map();
    for (const object of childrenOf(childOf(doc, 'ObjectData'), 'Object')) {
        const name = object.attrs.name;
        const properties = propertiesOf(object);
        objects.set(name, { name, type: types.get(name) || '', properties, label: text(properties.get('Label')) || name });
    }
    const labels = new Map([...objects.values()].map((o) => [o.name, o.label]));

    const views = new Map();
    for (const provider of childrenOf(descend(guiXml, 'Document', 'ViewProviderData'), 'ViewProvider')) {
        views.set(provider.attrs.name, propertiesOf(provider));
    }
    const shown = (object) => {
        const view = views.get(object.name)?.get('Visibility') || object.properties.get('Visibility');
        return view ? flag(view) : true;
    };
    async function coloursOf(object) {
        const view = views.get(object.name);
        if (!view) return [];
        const appearance = childOf(view.get('ShapeAppearance'), 'MaterialList')?.attrs.file;
        if (appearance) {
            const data = await read(appearance);
            if (data && data.length >= 28) return readMaterials(data);
        }
        const diffuse = childOf(view.get('DiffuseColor'), 'ColorList')?.attrs.file;
        if (diffuse) {
            const data = await read(diffuse);
            if (data && data.length >= 8) {
                const list = readColourList(data);
                if (list.length) return list;
            }
        }
        const single = valueOf(view.get('ShapeColor'), 'PropertyColor');
        return single ? [unpack(Number(single))] : [];
    }

    // Who holds whom: bodies hold their features, parts, assemblies and
    // groups their contents.
    const parent = new Map();
    for (const object of objects.values()) {
        if (!/^(PartDesign::Body|App::DocumentObjectGroup|Assembly::)/.test(object.type) && !isContainer(object.type)) continue;
        for (const child of links(object.properties.get('Group'))) parent.set(child, object.name);
    }
    const ancestors = (name) => {
        const out = [];
        for (let p = parent.get(name); p && !out.includes(p); p = parent.get(p)) out.push(p);
        return out;
    };
    const bodyOf = (name) => ancestors(name).find((p) => objects.get(p)?.type.startsWith('PartDesign::Body')) || null;
    const partOf = (name) => ancestors(name).find((p) => isContainer(objects.get(p)?.type || '')) || null;
    const placementOf = (name) => placementMatrix(objects.get(name)?.properties.get('Placement')) || IDENTITY;
    // Where a part puts its contents, nested parts included.
    const partMatrix = (part) => {
        let m = IDENTITY;
        for (let p = part; p; p = partOf(p)) m = multiply(placementOf(p), m);
        return m;
    };
    const toCm = (m) => multiply([MM, 0, 0, 0, 0, MM, 0, 0, 0, 0, MM, 0], m);

    // A component per part (or assembly), the root first.
    const components = [{ name: null, part: null, bodies: [], sketches: [], hidden: [] }];
    const componentOf = new Map([[null, components[0]]]);
    for (const name of order) {
        const object = objects.get(name);
        if (!object || !isContainer(object.type)) continue;
        const component = { name: object.label, label: object.label, part: name, bodies: [], sketches: [], hidden: [] };
        components.push(component);
        componentOf.set(name, component);
    }
    // In an assembly (FreeCAD's Assembly workbench), each part placed straight
    // in it, a body, a link or a plain shape, is a component of its own too,
    // so that it can move as its joints allow. It is placed by the assembly.
    const movingOf = new Map();
    for (const name of order) {
        const assembly = objects.get(name);
        if (!assembly?.type.startsWith('Assembly::AssemblyObject')) continue;
        for (const child of links(assembly.properties.get('Group'))) {
            const object = objects.get(child);
            if (!object || isContainer(object.type) || ORIGIN_TYPES.test(object.type) || isFlat(object.type)
                || /^(Assembly::|App::DocumentObjectGroup|App::FeaturePython$)/.test(object.type)) continue;
            const component = { name: object.label, label: object.label, part: name, bodies: [], sketches: [], hidden: [] };
            components.push(component);
            movingOf.set(child, component);
        }
    }
    const componentFor = (name) => movingOf.get(name) || movingOf.get(bodyOf(name)) || componentOf.get(partOf(name)) || components[0];

    // What to draw. A PartDesign body is drawn as a whole (its Shape is its
    // tip's); the features inside it are its history, not more bodies. Any
    // other object with a 3D shape outside a body is drawn too, and so is
    // each link to one (as an assembly places its parts): shown as saved, or
    // hidden but ready to show, up to a size where meshing everything hidden
    // would keep people waiting.
    const hasShape = (object) => {
        const file = object && shapeFile(object.properties.get('Shape'));
        return file && entries.has(file) && entries.get(file).size > 0 ? file : null;
    };
    const solids = [];
    const flats = [];
    const references = [];
    const externals = [];
    for (const name of order) {
        const object = objects.get(name);
        if (!object) continue;
        const { type, properties } = object;
        if (/^App::Link/.test(type)) {
            const linked = childOf(properties.get('LinkedObject'), 'XLink') || childOf(properties.get('LinkedObject'), 'Link');
            const targetName = linked?.attrs.name || linked?.attrs.value;
            if (linked?.attrs.file) {
                const file = linked.attrs.file.split(/[\\/]/).pop();
                const transform = properties.get('LinkTransform') && flag(properties.get('LinkTransform'));
                if (sibling && depth < 2) externals.push({ object, file, targetName, transform, placement: placementMatrix(properties.get('LinkPlacement')) || placementOf(name) });
                else references.push(`${file} (${targetName || 'linked object'})`);
                continue;
            }
            const target = objects.get(targetName);
            const file = hasShape(target);
            if (!file || isFlat(target.type)) continue;
            // A link moves its target to its own placement, unless it is set
            // to add its placement to the target's.
            const placement = placementMatrix(properties.get('LinkPlacement')) || placementOf(name);
            const transform = properties.get('LinkTransform') && flag(properties.get('LinkTransform'));
            solids.push({ object, file, source: target, matrix: transform ? placement : multiply(placement, invert(placementOf(targetName))) });
            continue;
        }
        if (ORIGIN_TYPES.test(type)) continue;
        // A BIM level or building (BuildingPart) keeps the shapes of all it
        // holds as its own, which FreeCAD doesn't draw: its contents are
        // drawn themselves.
        if (childOf(properties.get('Proxy'), 'Python')?.attrs.class === 'BuildingPart') continue;
        const file = hasShape(object);
        if (!file) {
            const mesh = meshFile(properties.get('Mesh'));
            if (mesh && entries.has(mesh) && entries.get(mesh).size > 0) solids.push({ object, file: mesh, source: object, matrix: placementOf(name) });
            continue;
        }
        if (isFlat(type)) { flats.push(object); continue; }
        if (bodyOf(name)) continue;
        solids.push({ object, file, source: object, matrix: IDENTITY });
    }

    // A body's exact shape, for exporting it: the file's, where `m` puts it.
    // `after` puts it somewhere else again, for a link to it.
    const exactly = (body, file, m) => (file.endsWith('.brp')
        ? giveExact(body, async (after) => readBrepShape(utf8.decode(await read(file)), after ? multiply(after, m) : m)) : body);

    let hiddenBytes = 0;
    const meshed = [];
    const counted = new Set();
    for (const solid of solids) {
        const component = componentFor(solid.object.name);
        const visible = shown(solid.object);
        const size = counted.has(solid.file) ? 0 : entries.get(solid.file).size;
        if (!/\.(brp|bms)$/.test(solid.file) || (!visible && hiddenBytes + size > hiddenLimit)) {
            component.hidden.push(solid.object.label);
            continue;
        }
        if (!visible) hiddenBytes += size;
        counted.add(solid.file);
        meshed.push({ ...solid, component, visible });
    }

    // Shapes several links share are meshed once. The next few shapes are
    // handed to the mesher ahead, so it can mesh some side by side and never
    // waits on one being unpacked, without unpacking a big document all at
    // once.
    const cache = new Map();
    const failures = [];
    let ahead = 0;
    const startUpTo = (end) => {
        for (; ahead < Math.min(end, meshed.length); ahead++) {
            const { file } = meshed[ahead];
            if (cache.has(file)) continue;
            const job = file.endsWith('.bms') ? read(file).then((bytes) => [readMeshKernel(bytes)]) : read(file).then((bytes) => mesh(bytes));
            job.catch(() => {});
            cache.set(file, job);
        }
    };
    for (let k = 0; k < meshed.length; k++) {
        const { object, file, source, matrix, component, visible } = meshed[k];
        let meshes;
        try {
            startUpTo(k + AHEAD);
            status({ stage: 'meshing', name: object.label, done: k + 1, total: meshed.length });
            meshes = await cache.get(file);
        } catch (error) {
            // One shape that won't mesh is listed instead of drawn; none
            // meshing at all means the mesher itself failed, which is the
            // preview failing.
            failures.push(error);
            component.hidden.push(object.label);
            continue;
        }
        if (!meshes.length || !meshes.some((m) => m.index.length)) continue;
        const place = toCm(multiply(partMatrix(component.part), matrix));
        const body = exactly(bodyFrom(meshes, place), file, place);
        // A link shows its target's colours unless it overrides them.
        const override = views.get(object.name)?.get('OverrideMaterial');
        const colours = await coloursOf(source === object || (override && flag(override)) ? object : source);
        if (colours.length > 1 && colours.length === body.faceStarts.length && colours.some((c) => c.join() !== colours[0].join())) {
            body.colors = new Float32Array(body.triangles.length);
            colours.forEach((rgb, f) => {
                const from = body.faceStarts[f] * 9;
                const to = f + 1 < body.faceStarts.length ? body.faceStarts[f + 1] * 9 : body.colors.length;
                for (let v = from; v < to; v += 3) body.colors.set(rgb, v);
            });
        } else if (colours.length) {
            body.color = colours[0];
        }
        body.name = object.label;
        body.object = object.name;
        body.hidden = !visible;
        const material = materialOf(object.properties) || (source !== object ? materialOf(source.properties) : null);
        if (material) {
            body.material = material.name;
            if (material.density) body.density = material.density;
        }
        component.bodies.push(body);
    }

    if (meshed.length && failures.length === meshed.length) throw failures[0];

    // Links into other documents beside this one: the linked body, or the
    // bodies of the linked part and the parts inside it, moved by the link
    // as a link in the same document would be. A hidden link isn't read,
    // and one whose document or object isn't there is listed as a reference.
    const linkedDocs = new Map();
    for (const { object, file, targetName, transform, placement } of externals) {
        const component = componentFor(object.name);
        if (!shown(object)) {
            component.hidden.push(object.label);
            continue;
        }
        if (!linkedDocs.has(file)) {
            linkedDocs.set(file, (async () => {
                const other = await sibling(file);
                return other ? readFreeCADFile(other, mesh, { status, sibling, depth: depth + 1 }) : null;
            })().catch(() => null));
        }
        const other = await linkedDocs.get(file);
        const all = other ? other.components.flatMap((c) => c.bodies) : [];
        const exact = all.filter((b) => b.object === targetName);
        const inside = (part) => {
            for (let p = part; p; p = other.parentOf(p)) if (p === targetName) return true;
            return false;
        };
        const drawn = !other ? []
            : !targetName ? all.filter((b) => !b.hidden)
                : exact.length ? exact
                    : other.components.filter((c) => c.part && inside(c.part)).flatMap((c) => c.bodies.filter((b) => !b.hidden));
        if (!drawn.length) {
            references.push(`${file} (${targetName || 'linked object'})`);
            continue;
        }
        // A link puts its target at its own placement, unless it adds to
        // the target's; the placement is in millimetres, the bodies in cm.
        const moved = transform ? placement : multiply(placement, invert(other.placementOf(targetName)));
        const m = multiply(partMatrix(component.part), moved).map((v, k) => (k % 4 === 3 ? v * MM : v));
        for (const body of drawn) {
            const own = exactOf(body);
            const linked = {
                ...body,
                name: drawn.length === 1 ? object.label : `${object.label}: ${body.name}`,
                hidden: false,
                object: object.name,
                triangles: applyAll(m, body.triangles.slice()),
                normals: body.normals ? rotateAll(m, body.normals.slice()) : null,
                edges: body.edges ? applyAll(m, body.edges.slice()) : body.edges,
            };
            component.bodies.push(own ? giveExact(linked, (after) => own(after ? multiply(after, m) : m)) : linked);
        }
    }

    for (const object of flats) {
        const file = shapeFile(object.properties.get('Shape'));
        const component = componentFor(object.name);
        const sketch = { name: object.label, lines: null, lineStarts: [] };
        if (file.endsWith('.brp')) {
            try {
                // A sketch in a body is placed in the body's coordinates.
                const body = bodyOf(object.name);
                let m = toCm(partMatrix(component.part));
                if (body) m = multiply(m, placementMatrix(objects.get(body).properties.get('Placement')) || IDENTITY);
                const edges = readBrepEdges(utf8.decode(await read(file)));
                const lines = [];
                for (const points of edges) {
                    sketch.lineStarts.push(lines.length / 6);
                    for (let p = 0; p + 1 < points.length; p++) lines.push(...apply(m, points[p]), ...apply(m, points[p + 1]));
                }
                if (lines.length) sketch.lines = new Float32Array(lines);
            } catch { /* an outline is a nicety */ }
        }
        component.sketches.push(sketch);
    }

    // The datum planes someone made (not the origin's three), placed as a
    // sketch is. A plane is the XY plane of its own placement.
    for (const name of order) {
        const object = objects.get(name);
        if (!object || !/^(PartDesign::Plane|Part::DatumPlane)$/.test(object.type)) continue;
        const component = componentFor(name);
        const body = bodyOf(name);
        let m = toCm(partMatrix(component.part));
        if (body) m = multiply(m, placementOf(body));
        m = multiply(m, placementOf(name));
        const origin = apply(m, [0, 0, 0]);
        const direction = (v) => apply(m, v).map((value, k) => (value - origin[k]) / MM);
        const plane = { name: object.label, origin, x: direction([1, 0, 0]), normal: direction([0, 0, 1]) };
        if ([...plane.origin, ...plane.x, ...plane.normal].every(Number.isFinite)) (component.planes ||= []).push(plane);
    }

    // The history: each body's features in order, then the features outside
    // bodies in document order. Sketches are steps too, as in Fusion's
    // timeline, and every feature that uses a sketch names it, so selecting
    // the feature lights the sketch up.
    const timeline = [];
    const step = (object) => {
        const sheet = new Sheet(expressionsOf(object.properties), labels);
        // A Python feature (Draft and most add-ons) is named by its class.
        const python = childOf(object.properties.get('Proxy'), 'Python')?.attrs.class || null;
        if (isSketch(object.type)) sketchDimensions(object.properties, sheet);
        else if (python === 'ShapeString') shapeString(object.properties, sheet);
        else (FEATURES[object.type]?.read || generic)(object.properties, sheet);
        if (object.properties.get('Suppressed') && flag(object.properties.get('Suppressed'))) sheet.settings.unshift(['State', 'Suppressed']);
        const profile = linkSubs(object.properties.get('Profile'))[0]?.object;
        timeline.push({
            name: object.label,
            object: object.name,
            title: isSketch(object.type) ? 'Sketch' : python ? python.replace(/([a-z])([A-Z])/g, '$1 $2') : TITLE_OF(object.type),
            kind: kindOfType(object.type),
            sketch: isSketch(object.type),
            profile: profile ? labels.get(profile) || profile : null,
            settings: sheet.settings,
            parameters: sheet.parameters,
        });
    };
    const inBodies = new Set();
    for (const name of order) {
        const object = objects.get(name);
        if (!object?.type.startsWith('PartDesign::Body')) continue;
        for (const feature of links(object.properties.get('Group'))) {
            inBodies.add(feature);
            const child = objects.get(feature);
            if (child && !ORIGIN_TYPES.test(child.type)) step(child);
        }
    }
    for (const name of order) {
        const object = objects.get(name);
        if (!object || inBodies.has(name) || ORIGIN_TYPES.test(object.type)) continue;
        // A spreadsheet's named cells are often the design's own parameters
        // (FreeCAD designs are driven from them), so they are a step too.
        if (object.type === 'Spreadsheet::Sheet') {
            const cells = (childOf(object.properties.get('cells'), 'Cells')?.children || []).filter((c) => c.name === 'Cell' && c.attrs.alias);
            if (cells.length) {
                timeline.push({
                    name: object.label, title: 'Spreadsheet', kind: 'other', sketch: false, profile: null, settings: [],
                    parameters: cells.slice(0, 200).map((c) => ({ role: c.attrs.alias, name: '', expression: (c.attrs.content || '').replace(/^=/, '= ') })),
                });
            }
            continue;
        }
        // Containers, links and plain imported shapes have no history to show.
        if (/^(PartDesign::Body|App::Part|App::DocumentObjectGroup|App::Link|Assembly::|Spreadsheet::|App::FeaturePython$|App::MaterialObject|Part::Feature$)/.test(object.type)) continue;
        if (!shapeFile(object.properties.get('Shape'))) continue;
        step(object);
    }

    // An assembly whose parts are all components of their own is left with
    // nothing to show, so it isn't listed (FreeCAD lists the parts under it).
    const placed = new Set([...movingOf.values()].map((c) => c.part));
    for (let k = components.length - 1; k > 0; k--) {
        const c = components[k];
        if (placed.has(c.part) && c === componentOf.get(c.part) && !c.bodies.length && !c.sketches.length && !c.planes?.length && !c.hidden.length) components.splice(k, 1);
    }
    const { joints, grounded } = readJoints(objects, order, { components, componentFor, partOf, partMatrix, placementOf, toCm });

    // The model as it was after the first `count` steps of the history. A
    // PartDesign feature keeps its body's whole shape as of that feature,
    // so a body is drawn as its last solid feature before the marker; any
    // other step's own shape is drawn unless a step before the marker used
    // it (a cut uses up the box it cut), as FreeCAD shows them. Bodies the
    // history doesn't make (links, imported shapes) stay as they are.
    // `meshWith(bytes)` triangulates a shape file, as `mesh` does.
    const stepObjects = timeline.map((s) => s.object || null);
    const replaced = new Set();
    for (const name of stepObjects) if (name) replaced.add(bodyOf(name) || name);
    const DATUM = /^PartDesign::(Plane|Line|Point|CoordinateSystem|ShapeBinder|SubShapeBinder|Body)/;
    const usedBy = (object) => {
        const out = new Set();
        for (const [key, property] of object.properties) {
            // What it's attached to or grouped with isn't used up by it.
            if (/^(Group|ExpressionEngine|Support|AttachmentSupport|MapMode|Origin|Tip|BaseFeature)$/.test(key)) continue;
            for (const name of links(property)) out.add(name);
            for (const { object: name } of linkSubs(property)) out.add(name);
            const single = link(property);
            if (single) out.add(single);
        }
        return out;
    };
    const rolled = new Map();
    // A body stops at its Tip, as FreeCAD draws it; features after the Tip
    // are kept but not shown.
    const pastTip = new Set();
    for (const object of objects.values()) {
        if (!object.type.startsWith('PartDesign::Body')) continue;
        const features = links(object.properties.get('Group'));
        const tip = link(object.properties.get('Tip'));
        const at = features.indexOf(tip);
        if (at >= 0) for (const name of features.slice(at + 1)) pastTip.add(name);
    }
    async function rollback(count, meshWith) {
        const before = stepObjects.slice(0, count).filter(Boolean);
        const last = new Map();
        const free = [];
        for (const name of before) {
            const object = objects.get(name);
            if (!object || isFlat(object.type) || !hasShape(object)) continue;
            const body = bodyOf(name);
            if (body) { if (!DATUM.test(object.type) && !pastTip.has(name)) last.set(body, name); } else free.push(name);
        }
        // Whatever a step before the marker used (a body a cut took, a box
        // a body was built on) is used up by then.
        const used = new Set();
        for (const name of before) {
            const object = objects.get(name);
            const owner = bodyOf(name) || name;
            for (const other of usedBy(object)) if (other !== name && other !== owner && bodyOf(other) !== owner) used.add(bodyOf(other) || other);
            const base = link(object?.properties.get('BaseFeature'));
            if (base && bodyOf(name) && !bodyOf(base)) used.add(base);
        }
        // What a later step uses was hidden by that step, not by the user.
        const usedLater = new Set();
        for (const name of stepObjects.slice(count).filter(Boolean)) {
            const object = objects.get(name);
            if (!object) continue;
            for (const other of usedBy(object)) usedLater.add(bodyOf(other) || other);
            const base = link(object.properties.get('BaseFeature'));
            if (base) usedLater.add(bodyOf(base) || base);
        }
        const drawn = [...last].filter(([owner]) => !used.has(owner)).map(([owner, name]) => ({ owner, name }))
            .concat(free.filter((name) => !used.has(name)).map((name) => ({ owner: name, name })));
        const bodies = [];
        const meshOf = (name) => {
            const file = hasShape(objects.get(name));
            if (!file.endsWith('.brp')) return null;
            if (!rolled.has(file)) {
                const job = read(file).then((bytes) => meshWith(bytes));
                // A failed mesh is tried again next time.
                job.catch(() => rolled.delete(file));
                rolled.set(file, job);
            }
            return rolled.get(file);
        };
        const jobs = [];
        for (const [k, { owner, name }] of drawn.entries()) {
            while (jobs.length < Math.min(k + AHEAD, drawn.length)) jobs.push(meshOf(drawn[jobs.length].name));
            if (!jobs[k]) continue;
            let meshes;
            try { meshes = await jobs[k]; } catch { continue; }
            if (!meshes.length || !meshes.some((m) => m.index.length)) continue;
            const component = componentFor(owner);
            const place = toCm(partMatrix(component.part));
            const body = exactly(bodyFrom(meshes, place), hasShape(objects.get(name)), place);
            // The owner's colour: a feature's faces don't match its body's.
            const colours = await coloursOf(objects.get(owner));
            if (colours.length) body.color = colours[0];
            body.name = objects.get(owner).label;
            body.object = owner;
            // Saved hidden, and not by a later step that used it, stays hidden.
            body.hidden = !shown(objects.get(owner)) && !usedLater.has(owner);
            const index = components.indexOf(component);
            bodies.push({ component: index < 0 ? 0 : index, body });
        }
        return { bodies, replaces: (body) => replaced.has(body.object) };
    }

    // Who made the file and when, as FreeCAD keeps them on the document.
    const detail = (label, value) => (value ? [[label, value]] : []);
    const when = (value) => (value ? value.replace('T', ' ').replace(/([+-]\d\d:\d\d|Z)$/, ' ($1)') : '');
    const details = [
        ...detail('Created', when(text(docProperties.get('CreationDate')))),
        ...detail('Created by', text(docProperties.get('CreatedBy'))),
        ...detail('Last changed', when(text(docProperties.get('LastModifiedDate')))),
        ...detail('Last changed by', text(docProperties.get('LastModifiedBy'))),
        ...detail('Company', text(docProperties.get('Company'))),
        ...detail('Comment', text(docProperties.get('Comment'))),
        ...detail('License', text(docProperties.get('License'))),
        ...detail('Saved with', doc?.attrs?.ProgramVersion ? `FreeCAD ${doc.attrs.ProgramVersion}` : ''),
    ];

    // The thumbnail FreeCAD saves with the document (when its setting is on).
    let picture = null;
    try { picture = entries.has('thumbnails/Thumbnail.png') ? await read('thumbnails/Thumbnail.png') : null; } catch { /* a nicety */ }
    return {
        name: text(docProperties.get('Label')) || null,
        rootName: null,
        references,
        components,
        joints,
        grounded,
        details,
        timeline,
        hiddenBodies: components.flatMap((c) => c.hidden),
        upAxis: 'z',
        picture,
        // For a document that links into this one: where an object sits,
        // and which part holds a part.
        placementOf,
        parentOf: (name) => partOf(name),
        rollbackWith: stepObjects.some(Boolean) ? rollback : null,
    };
}

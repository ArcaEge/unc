// Reads one .f3d: its display data, names, timeline and materials, and
// the designs it links to.

import { listZip, unzipEntry } from '../../core/zip.js';
import { paintBodies, readAppearances, readAssetNames } from './appearances.js';
import { entryEnding, findUtf16 } from './bytes.js';
import { nameComponentSketches, nameComponents, readComponents } from './components.js';
import { describeFaces, drawHiddenBodies, readBreps } from './exact.js';
import { exactEntry, lookOf, readHistoryOf } from './history.js';
import { bodyRecords, nameBodies, nameSketches, readBodies, readBodyRecords, readRootName, readUpAxis } from './names.js';
import { multiply, placeComponent, readScene } from './scene.js';
import { attachParameters, readParameters, readTimeline } from './timeline.js';

const utf8 = new TextDecoder();

// A function that reads histories, once however many ask, with how many bytes
// they unpack to and `forget`, for when the crew that read them has stopped.
function once(read, entries) {
    let reading = null;
    const ask = (crew) => (reading ||= read(crew).catch((error) => { reading = null; throw error; }));
    ask.size = entries.reduce((sum, entry) => sum + (entry?.size || 0), 0);
    ask.forget = () => { reading = null; };
    return ask;
}

export async function readDesign(bytes) {
    const entries = listZip(bytes);
    const world = entryEnding(entries, 'OGS/DefaultScene/world');
    const stream = entryEnding(entries, 'OGS/DefaultScene/stream_mesh_000');
    const packed = entryEnding(entries, 'OGS/DefaultScene/Fusion_mesh_000');
    const segment = entryEnding(entries, 'FusionDesignSegmentType1/BulkStream.dat');
    let exactFaces = null;
    let brepHistory = null;
    let componentHistories = null;
    let componentSections = null;
    let components = world && stream
        ? readScene(await unzipEntry(world), await unzipEntry(stream), packed ? await unzipEntry(packed) : null)
        : null;
    const bulk = segment ? await unzipEntry(segment) : null;
    // The colour of a face given its own appearance, by the material id its
    // B-rep tags it with; set once the appearances are read.
    const looks = { colour: () => null, paint: () => {} };
    const faceColour = (id) => (bulk && id ? looks.colour(lookOf(bulk, id)) : null);
    // Paints a body by its faces' own materials, as the drawn ones are.
    faceColour.paint = (body, appearance, materials) => looks.paint(Object.assign(body, {
        appearance: appearance || null, faceAppearances: Array.from(body.faceStarts, (_, k) => (materials?.[k] && lookOf(bulk, materials[k])) || null),
    }));
    const design = components && bulk ? readComponents(bulk) : null;
    const features = bulk ? readTimeline(bulk, [...design?.components.values() ?? []].slice(1).map((component) => component.section)) : [];
    const timeline = features.filter((feature) => !feature.copied);
    if (bulk) attachParameters(timeline, readParameters(bulk));
    if (components && design && components.some((c) => c.instance !== null && c.instance !== design.root)) {
        // Each component names its own bodies; copies of one share them.
        components = nameComponents(components, design);
        const found = readBodies(bulk, components.flatMap((component) => component.component?.bodies || []));
        // Newer files don't say whose each body is, so there all are looked
        // through, and which are hidden isn't known until their exact shapes
        // are read.
        const everyBody = readBodyRecords(bulk);
        for (const component of components) {
            const ids = component.component?.bodies;
            component.hidden = ids ? nameBodies([component], bodyRecords(bulk, ids, found), component.matrix) : [];
            if (!ids) nameBodies([component], everyBody, component.matrix, 0.1);
        }
        nameComponentSketches(components, features);
        // Newer files don't list whose each sketch is either, which matters
        // little where one component has them all.
        const sketched = components.filter((component) => component.sketches.length);
        if (sketched.length === 1 && !sketched[0].component?.sketches) nameSketches(sketched, timeline);
        // Each component's own history, from the B-rep file its record names.
        const histories = components.map((component) => (component.component?.brep ? entryEnding(entries, component.component.brep) : null));
        if (histories.some(Boolean)) {
            componentHistories = once((crew) => Promise.all(components.map((component, k) => (histories[k]
                ? readHistoryOf(crew, histories[k], component, { records: everyBody, own: false }, component.matrix, faceColour).catch((error) => { if (error.stopped) throw error; return null; }) : null))), histories);
            componentSections = components.map((component) => component.component?.section ?? -1);
        }
    } else if (components && bulk) {
        // Everything is the root component's here; a construction plane
        // drawn in a node of its own joins the rest.
        const planesOnly = components.filter((c) => !c.bodies.length && !c.sketches.length);
        const kept = components.filter((c) => c.bodies.length || c.sketches.length);
        if (kept.length && planesOnly.length) {
            kept[0].planes.push(...planesOnly.flatMap((c) => c.planes));
            components = kept;
        }
        // A design whose scene draws nothing of its own (an assembly of
        // designs it references) still has its root component.
        if (!components.length) components.push({ bodies: [], sketches: [], planes: [], instance: null });
        components.forEach((component) => { component.hidden = []; });
        const records = readBodyRecords(bulk);
        if (components.length) components[0].hidden = nameBodies(components, records);
        // The exact geometry draws hidden bodies, so it is read first when
        // there are any. Otherwise it only tells measuring what each face
        // is (a cylinder of this radius, ...), and the viewer asks for it
        // once the design is on screen.
        const root = components[0];
        if (root.hidden.length) {
            const breps = await readBreps(entries);
            if (breps) {
                drawHiddenBodies(root, records, breps);
                describeFaces(root, records, breps);
            }
        } else {
            exactFaces = async () => {
                const breps = await readBreps(entries);
                if (breps) describeFaces(root, records, breps);
                return Boolean(breps);
            };
        }
        nameSketches(components, timeline);
        const entry = exactEntry(entries);
        // A linked design's root sits where the design that links it puts it.
        if (entry) brepHistory = once((crew) => readHistoryOf(crew, entry, root, { records, own: true }, root.reference ? root.matrix : null, faceColour), [entry]);
    }
    const hiddenBodies = components ? components.flatMap((component) => component.hidden || []) : [];
    // The density of the design's physical material, in g/cm\u00b3.
    let material = null;
    if (components) {
        const appearances = {
            colours: new Map(), material: null, looks: new Map(), lookNames: new Map(), materialLook: null,
            physical: new Set(), densities: new Set(), classes: new Set(),
        };
        for (const [name, entry] of entries) {
            if (!name.endsWith('.protein')) continue;
            try {
                const asset = listZip(await unzipEntry(entry));
                const properties = entryEnding(asset, 'AssetData/InstanceProperties.bin');
                if (properties) readAppearances(await unzipEntry(properties), appearances);
                const definitions = entryEnding(asset, 'AssetData/DefinitionIteratorProperties.bin');
                if (definitions) readAssetNames(await unzipEntry(definitions), appearances);
            } catch { /* colours are a nicety */ }
        }
        paintBodies(components, appearances);
        looks.colour = (id) => (id && appearances.colours.get(id)?.rgb) || null;
        looks.paint = (body) => paintBodies([{ bodies: [body] }], appearances);
        // Only a design with one physical material says which density every
        // body has; a body's own material isn't read.
        if (appearances.physical.size === 1 && appearances.densities.size === 1) {
            material = { density: [...appearances.densities][0] / 1000 };
            if (appearances.classes.size === 1) material.kind = [...appearances.classes][0].split('.').join(' \u203a ');
        }
    }
    // The picture Fusion saved of the design (its own render, as the Data
    // Panel shows it).
    const picture = entryEnding(entries, 'Previews/big.png') || entryEnding(entries, 'Previews/small.png');
    let pictureBytes = null;
    try { pictureBytes = picture ? await unzipEntry(picture) : null; } catch { /* a nicety too */ }
    return {
        components, timeline, hiddenBodies, material, picture: pictureBytes, exactFaces, brepHistory, componentHistories, componentSections,
        rootName: bulk ? readRootName(bulk) : null,
        upAxis: bulk ? readUpAxis(bulk) : null,
    };
}

// An .f3z's root design can be an assembly of the other designs in it,
// each an external reference ("XREF"): its RedirectionsStream lists them,
// each with a GUID that the root's design segment writes just after (or,
// for some, just before) the reference's placement, a row-major 4×4 of
// doubles. Each referenced design's components join the root's, moved
// there, the referenced design's own root named as Fusion names it, with
// its version. Returns the names of the designs placed.
export async function placeReferences(design, rootBytes, entries, names) {
    const placed = new Set();
    if (!design.components) return placed;
    const rootEntries = listZip(rootBytes);
    const redirections = entryEnding(rootEntries, 'RedirectionsStream.dat');
    const segment = entryEnding(rootEntries, 'FusionDesignSegmentType1/BulkStream.dat');
    if (!redirections || !segment) return placed;
    let stream;
    try { stream = JSON.parse(utf8.decode(await unzipEntry(redirections))); } catch { return placed; }
    const versions = new Map((stream.designs || []).map((d) => [d.targetFileName, d['file-version']]));
    const bulk = await unzipEntry(segment);
    const view = new DataView(bulk.buffer, bulk.byteOffset, bulk.byteLength);
    const matrixAt = (k) => {
        if (k < 0 || k + 128 > bulk.length) return null;
        const m = Array.from({ length: 16 }, (_, j) => view.getFloat64(k + j * 8, true));
        if (m[12] || m[13] || m[14] || m[15] !== 1 || !m.every(Number.isFinite)) return null;
        if ([0, 4, 8].some((r) => Math.abs(Math.hypot(m[r], m[r + 1], m[r + 2]) - 1) > 1e-6)) return null;
        // As the scene's are: column by column.
        return [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, m[3], m[7], m[11], 1];
    };
    for (const reference of stream.references || []) {
        if (reference.type !== 'XREF' || !entries.has(reference.relativePath)) continue;
        const guid = reference.properties?.map((p) => p.neutronRole?.value).find(Boolean);
        const at = guid ? findUtf16(bulk, guid, 0, bulk.length) : -1;
        if (at < 0) continue;
        // The nearest placement to the GUID.
        let matrix = null;
        for (let d = 0; d < 800 && !matrix; d++) matrix = matrixAt(at - 4 - 128 - d) || matrixAt(at + guid.length * 2 + d);
        let referenced;
        try { referenced = await readDesign(await unzipEntry(entries.get(reference.relativePath))); } catch { continue; }
        if (!referenced.components?.length) continue;
        const name = names.get(reference.relativePath) || 'Design';
        const version = versions.get(reference.relativePath);
        const first = design.components.length;
        referenced.components.forEach((component, k) => {
            if (matrix) {
                placeComponent(component, matrix);
                component.matrix = component.matrix ? multiply(matrix, component.matrix) : matrix;
            }
            if (!k) component.name = version ? `${name} v${version}` : name;
            // Its own components sit under its root.
            component.parent = k ? first + (component.parent ?? 0) : null;
            component.reference = true;
        });
        design.components.push(...referenced.components);
        design.hiddenBodies.push(...(referenced.hiddenBodies || []));
        placed.add(reference.relativePath);
        // Where the root names it, so its insert step can be found; its
        // components, and its own design for its timeline and history.
        (design.links ||= []).push({ at, first, count: referenced.components.length, design: referenced });
    }
    return placed;
}

// A linked design's own timeline follows the step that inserts it, as
// Fusion shows it when the link is opened. The root names each link a little
// before the record of the step that inserts it, so each insert step takes
// the nearest name before it that no other step has taken.
export function linkTimelines(design) {
    const links = design.links || [];
    if (!links.length) return;
    const inserts = design.timeline.filter((step) => /insert/i.test(step.name) && Number.isFinite(step.at));
    const pairs = [];
    inserts.forEach((step) => links.forEach((link, k) => { if (link.at < step.at) pairs.push([step.at - link.at, step, k]); }));
    const taken = new Set();
    for (const [, step, k] of pairs.sort((x, y) => x[0] - y[0])) {
        if (step.link !== undefined || taken.has(k)) continue;
        step.link = k;
        taken.add(k);
    }
    const timeline = [];
    for (const step of design.timeline) {
        timeline.push(step);
        if (step.link === undefined) continue;
        for (const own of links[step.link].design.timeline || []) timeline.push({ ...own, link: step.link, linked: true });
    }
    design.timeline = timeline;
}

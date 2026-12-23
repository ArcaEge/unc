// Where a STEP file's shapes will be, read from its assembly tree, before
// OpenCascade has said so. It is a guess, and is held against what OpenCascade
// makes of the file: it only lets the meshing start meanwhile, which needs to
// know how big the design is.

import { frameOf } from './bounds.js';
import { textOf, valuesOf } from './graph.js';

const MOST_PLACES = 200000;
const DEEPEST = 60;

// The 3x4 matrix that does `first` and then `then`.
export function after(then, first) {
    const out = [];
    for (let row = 0; row < 3; row++) {
        const [a, b, c, d] = then.slice(row * 4, row * 4 + 4);
        for (let k = 0; k < 4; k++) out.push(a * first[k] + b * first[4 + k] + c * first[8 + k] + (k === 3 ? d : 0));
    }
    return out;
}
// What undoes a matrix that only moves, turns and scales evenly.
export function undone(m) {
    const by = m[0] ** 2 + m[4] ** 2 + m[8] ** 2;
    const out = [];
    for (let k = 0; k < 3; k++) {
        const row = [m[k] / by, m[4 + k] / by, m[8 + k] / by];
        out.push(...row, -(row[0] * m[3] + row[1] * m[7] + row[2] * m[11]));
    }
    return out;
}

const PREFIX = { '.EXA.': 1e18, '.PETA.': 1e15, '.TERA.': 1e12, '.GIGA.': 1e9, '.MEGA.': 1e6, '.KILO.': 1e3, '.HECTO.': 1e2, '.DECA.': 10, '.DECI.': 0.1, '.CENTI.': 0.01, '.MILLI.': 1e-3, '.MICRO.': 1e-6, '.NANO.': 1e-9 };

// [{ item, root, matrix }], the matrix from the shape's own unit to mm, or
// null where the tree has something that isn't understood. `itemsOf` gives the
// items that a record of a shape stands for.
export function guessPlaces(graph, itemsOf) {
    const { count, kinds, names, refs, refsFrom, indexOf } = graph;
    const read = (k) => valuesOf(textOf(graph, k));
    const to = (value) => (value?.ref === undefined ? -1 : indexOf(value.ref));
    const kindOf = (k) => (k < 0 ? '' : names[kinds[k]]);
    const all = new Map();
    const wanted = names.map((name) => (/^(PRODUCT_DEFINITION|PRODUCT_DEFINITION_SHAPE|SHAPE_DEFINITION_REPRESENTATION|CONTEXT_DEPENDENT_SHAPE_REPRESENTATION|NEXT_ASSEMBLY_USAGE_OCCURRENCE|SHAPE_REPRESENTATION_RELATIONSHIP|REPRESENTATION_RELATIONSHIP)$/.test(name) ? name : null));
    for (let k = 0; k < count; k++) {
        const name = wanted[kinds[k]];
        if (!name) continue;
        if (!all.has(name)) all.set(name, []);
        all.get(name).push(k);
    }
    const each = (name) => all.get(name) || [];

    // What each product shape is of, a product or a use of one, and the
    // representations that show it.
    const definitionOf = new Map(each('PRODUCT_DEFINITION_SHAPE').map((k) => [k, to(read(k)[2])]));
    const shownBy = new Map();
    for (const k of each('SHAPE_DEFINITION_REPRESENTATION')) {
        const [shape, shown] = read(k).map(to);
        const of = definitionOf.get(shape);
        if (kindOf(of ?? -1) !== 'PRODUCT_DEFINITION') continue;
        if (!shownBy.has(of)) shownBy.set(of, []);
        shownBy.get(of).push(shown);
    }
    const beside = new Map();
    for (const k of [...each('SHAPE_REPRESENTATION_RELATIONSHIP'), ...each('REPRESENTATION_RELATIONSHIP')]) {
        const [, , a, b] = read(k).map(to);
        for (const [one, other] of [[a, b], [b, a]]) { if (!beside.has(one)) beside.set(one, []); beside.get(one).push(other); }
    }
    // The product's representations, with those that say more of the same.
    const shows = (product) => [...new Set((shownBy.get(product) || []).flatMap((k) => [k, ...(beside.get(k) || [])]))];

    const uses = new Map();
    const used = new Set();
    for (const k of each('NEXT_ASSEMBLY_USAGE_OCCURRENCE')) {
        const [, , , whole, part] = read(k).map(to);
        if (!uses.has(whole)) uses.set(whole, []);
        uses.get(whole).push({ use: k, part });
        used.add(part);
    }
    const relationOf = new Map(each('CONTEXT_DEPENDENT_SHAPE_REPRESENTATION').map((k) => { const [relation, shape] = read(k).map(to); return [definitionOf.get(shape), relation]; }));

    const placement = (k) => {
        const { at, x, y, z } = frameOf(graph, k);
        return [0, 1, 2].flatMap((n) => [x[n], y[n], z[n], at[n]]);
    };
    // How long a representation's unit is, in mm.
    const lengths = new Map();
    function lengthOf(shown) {
        const own = refs.subarray(refsFrom[shown], refsFrom[shown + 1]);
        const context = own.at(-1);
        if (lengths.has(context)) return lengths.get(context);
        const units = (read(context).find((part) => part.kind === 'GLOBAL_UNIT_ASSIGNED_CONTEXT')?.values[0] || []).map(to);
        const unit = units.find((k) => /(^| )LENGTH_UNIT( |$)/.test(kindOf(k)));
        const measure = (k, depth = 0) => {
            if (k === undefined || k < 0 || depth > 4) return NaN;
            const parts = Object.fromEntries(read(k).map((part) => [part?.kind, part?.values]));
            if (parts.SI_UNIT) return parts.SI_UNIT[0] ? PREFIX[parts.SI_UNIT[0].text] * 1000 : 1000;
            const by = parts.CONVERSION_BASED_UNIT ? read(to(parts.CONVERSION_BASED_UNIT[1])) : [];
            return (by[0]?.values?.[0] ?? by[0]) * measure(to(by[1]), depth + 1);
        };
        const made = measure(unit);
        lengths.set(context, made);
        return made;
    }
    const scaled = (m, by) => m.map((x) => x * by);

    const places = [];
    let roots = 0;
    // The shapes in a representation, `matrix` being where it is, in mm.
    function shapesIn(shown, matrix, root, depth) {
        if (depth > DEEPEST || places.length > MOST_PLACES) throw new Error('too deep');
        for (const item of read(shown)[1]?.map(to) || []) {
            for (const one of itemsOf(item)) places.push({ item: one, root, matrix: after(matrix, scaled([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], lengthOf(shown))) });
            if (kindOf(item) !== 'MAPPED_ITEM') continue;
            const [, map, target] = read(item).map(to);
            const [origin, source] = read(map).map(to);
            const unit = [lengthOf(shown), lengthOf(source)];
            const [there, here] = [placement(target), placement(origin)].map((m, n) => { const out = [...m]; for (const k of [3, 7, 11]) out[k] *= unit[n]; return out; });
            shapesIn(source, after(matrix, after(there, undone(here))), root, depth + 1);
        }
    }
    let steps = 0;
    function walk(product, matrix, root, depth) {
        if (depth > DEEPEST || ++steps > MOST_PLACES) throw new Error('too deep');
        // OpenCascade lists the parts of an assembly before its own shapes.
        for (const { use, part } of uses.get(product) || []) {
            const relation = relationOf.get(use);
            if (relation === undefined) throw new Error('not placed');
            const parts = Object.fromEntries(read(relation).map((one) => [one?.kind, one?.values]));
            const [, , one, other] = (parts.REPRESENTATION_RELATIONSHIP || []).map(to);
            const by = to(parts.REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION?.[0]);
            if (kindOf(by) !== 'ITEM_DEFINED_TRANSFORMATION') throw new Error('not placed');
            const [first, second] = [[one, 2], [other, 3]].map(([shown, n]) => {
                const m = placement(to(read(by)[n]));
                for (const k of [3, 7, 11]) m[k] *= lengthOf(shown);
                return m;
            });
            const forward = shows(part).includes(one);
            walk(part, after(matrix, forward ? after(second, undone(first)) : after(first, undone(second))), root, depth + 1);
        }
        for (const shown of shows(product)) shapesIn(shown, matrix, root, depth);
    }
    try {
        for (const product of each('PRODUCT_DEFINITION')) {
            if (used.has(product)) continue;
            const before = places.length;
            walk(product, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], roots, 0);
            if (places.length > before) roots++;
        }
    } catch {
        return null;
    }
    return places.length && places.every(({ matrix }) => matrix.every(Number.isFinite)) ? { places, roots } : null;
}

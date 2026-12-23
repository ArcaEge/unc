// Rolling a design's bodies back along its timeline.

import { roomAhead } from '../../core/background.js';
import { historyCrew } from './crew.js';

// A Fusion file keeps its modelling kernel's undo history with the B-rep,
// and each timeline feature the state it ended on, so the shapes at any
// step are read straight from it (crates/fusion), as Fusion's own
// rollback shows them. Only a design whose bodies all sit in one component
// rolls back its bodies; the others roll back their sketches only.
export function withHistory(design) {
    const crew = historyCrew();
    const history = rolling(design, crew);
    const exact = exactParts(design);
    if (!history && !exact.length) return design;
    const stop = () => { crew.stop(); for (const { read } of exact) read.forget(); };
    design.dispose = stop;
    // A design let go of without dispose() takes its workers with it.
    unused.register(stop, crew);
    let used = false;
    if (exact.length) design.loadHidden = hiddenLoader(design, exact, crew, () => { used = true; });
    if (!history) return design;
    const { rollback } = history;
    design.rollback = (count) => { used = true; return rollback(count); };
    design.rollbackLive = true;
    // Gets the first rollback ready, till `signal` says to leave it. What
    // has been read by then stays, but not what is half read.
    if (crew.apart) {
        ahead.set(design, async (signal) => {
            if (history.size > roomAhead()) return;
            let read = false;
            signal.addEventListener('abort', () => { if (read) crew.quiet(); else if (!used) stop(); });
            const meshAhead = await history.open();
            read = true;
            if (!signal.aborted) meshAhead?.(likely(design.timeline.length));
        });
    }
    return design;
}

const unused = new FinalizationRegistry((crew) => crew.stop());

// What gets each design's first rollback ready.
const ahead = new WeakMap();
export const getReady = (design, signal) => ahead.get(design)?.(signal);

// The steps likely to be gone to first: the last but one, then the middle
// and the quarters, whose faces most of the others share.
const likely = (count) => [count - 1, count >> 1, (count * 3) >> 2, count >> 2].filter((k) => k > 0);

// Where the exact shapes of a design's components are, and of the designs it
// links to: which components, and what reads them.
function exactParts(design) {
    const links = design.links || [];
    const parts = [{ first: 0, count: links[0]?.first ?? design.components?.length ?? 0, from: design }, ...links.map(({ first, count, design: from }) => ({ first, count, from }))];
    return parts.flatMap(({ first, count, from }) => {
        const read = from.brepHistory || from.componentHistories;
        return read ? [{ first, count, read }] : [];
    });
}

// Gives the bodies that were hidden when the file was saved, which it keeps no
// display mesh of, as [{ component, body }], once they have been worked out.
// They join the design's components by then, and the names of hidden bodies
// that it lists are of those that couldn't be. With `ahead` it is for
// showing them in case they are wanted: null where that would hold the page
// up or take more memory than there is to spare.
function hiddenLoader(design, exact, crew, using) {
    let loading = null;
    const load = async () => {
        const found = [];
        const read = await Promise.all(exact.map((part) => part.read(crew).catch((error) => { if (error.stopped) throw error; return null; })));
        read.forEach((histories, p) => {
            const { first, count } = exact[p];
            for (let k = first; k < first + count; k++) {
                const states = Array.isArray(histories) ? histories[k - first] : k === first ? histories : null;
                if (!states) continue;
                const { bodies, refused } = states.hidden();
                const component = design.components[k];
                component.hidden = refused;
                for (const body of bodies) {
                    component.bodies.push(body);
                    found.push({ component: k, body });
                }
            }
        });
        design.hiddenBodies = design.components.flatMap((component) => component.hidden || []);
        return found;
    };
    return ({ ahead: spare = false } = {}) => {
        const size = exact.reduce((sum, { read }) => sum + read.size, 0);
        if (spare && (!crew.apart || size > roomAhead())) return Promise.resolve(null);
        using();
        return (loading ||= load().catch((error) => { loading = null; throw error; }));
    };
}

// How a design rolls back, or null: `rollback`; `open`, which reads what it
// takes and gives a function that meshes some steps ahead; and the bytes the
// history unpacks to.
function rolling(design, crew) {
    if (design.links?.length) return withLinks(design, crew);
    if (design.componentHistories && design.timeline.length) return withComponentHistories(design, crew);
    const holding = design.components.filter((component) => component.bodies.length);
    if (holding.length > 1 || !design.timeline.length || !design.brepHistory) return null;
    // (None is drawn where every body was hidden.)
    const component = holding[0] || design.components[0];
    const at = design.components.indexOf(component);
    const open = () => design.brepHistory(crew);
    // The state the last feature before the marker ended on; before
    // the first, none.
    const numberAt = (count) => {
        const done = design.timeline.slice(0, count).map((step) => step.id).filter((id) => Number.isFinite(id) && id >= 0);
        return done.length ? Math.max(...done) : -Infinity;
    };
    return {
        size: design.brepHistory.size,
        open: async () => {
            const states = await open();
            return states?.states.length && ((counts) => states.ahead(counts.map(numberAt).filter((number) => states.states.includes(number))));
        },
        rollback: async (count) => {
            const states = await open();
            if (!states?.states.length) throw new Error('this file keeps no history to roll back with');
            const number = numberAt(count);
            // A file can keep fewer states than features (the kernel merges
            // older ones); a step between two kept ones can't be shown as it was.
            if (number !== -Infinity && !states.states.includes(number)) {
                return { bodies: null, note: 'Bodies shown finished: the file skips this step.' };
            }
            return {
                bodies: (await states(number)).map((body) => ({ component: at, body })),
                replaces: (body) => component.bodies.includes(body),
            };
        },
    };
}

// Which component each step of a timeline changed, by place in the list, or -1:
// the one whose history has it as a state. Each counts its own, so a step's id
// can turn up in several; then it is the one whose last step so far is the one
// this step says came before it. Where that leaves more than one (or none), it
// is the one whose record comes last before the step in the design.
export function ownersOf(timeline, states, sections) {
    const last = states.map((list) => list?.[0]);
    return timeline.map((step) => {
        if (!Number.isFinite(step.id) || step.id < 0) return -1;
        const all = [...states.keys()].filter((k) => states[k]?.includes(step.id));
        const next = all.filter((k) => last[k] === step.previous);
        const candidates = next.length ? next : all;
        const before = candidates.filter((k) => sections[k] >= 0 && sections[k] <= step.at);
        const owner = before.length ? before.reduce((best, k) => (sections[k] > sections[best] ? k : best)) : candidates[0] ?? -1;
        if (owner >= 0) last[owner] = step.id;
        return owner;
    });
}

// An assembly keeps each component's history in that component's own B-rep
// file, and each timeline feature is a state of the one it changed.
function withComponentHistories(design, crew) {
    const open = () => design.componentHistories(crew);
    const sections = design.componentSections || [];
    let owners = null;
    // Each component's state after `count` steps.
    const numbersAt = (histories, count) => {
        owners ||= ownersOf(design.timeline, histories.map((h) => h?.states), sections);
        return histories.map((states, k) => {
            const own = states ? design.timeline.slice(0, count).filter((_, at) => owners[at] === k).map((step) => step.id) : [];
            // Before its first feature the component has no bodies yet.
            return own.length ? Math.max(...own) : -Infinity;
        });
    };
    return {
        size: design.componentHistories.size,
        open: async () => {
            const histories = await open();
            return (counts) => {
                for (const numbers of counts.map((count) => numbersAt(histories, count))) {
                    histories.forEach((states, k) => { if (states?.states.includes(numbers[k])) states.ahead([numbers[k]]); });
                }
            };
        },
        rollback: async (count) => {
            const histories = await open();
            if (!histories.some((states) => states?.states.length)) throw new Error('this file keeps no history to roll back with');
            const numbers = numbersAt(histories, count);
            const bodies = [];
            const replaced = new Set();
            let kept = false;
            for (let k = 0; k < histories.length; k++) {
                const states = histories[k];
                if (!states?.states.length) continue;
                const number = numbers[k];
                if (number !== -Infinity && !states.states.includes(number)) {
                    kept = true;
                    continue;
                }
                for (const body of await states(number)) bodies.push({ component: k, body });
                for (const body of design.components[k].bodies) replaced.add(body);
            }
            return {
                bodies,
                replaces: (body) => replaced.has(body),
                note: kept ? 'Some bodies shown finished: their files skip this step.' : null,
            };
        },
    };
}

// An assembly of linked designs: each rolls back along its own steps, which
// follow its insert step in the timeline, and before that step it isn't
// there at all.
function withLinks(design, crew) {
    const parts = design.links.map((link) => {
        const own = rolling({
            components: design.components.slice(link.first, link.first + link.count),
            timeline: link.design.timeline || [],
            brepHistory: link.design.brepHistory,
            componentHistories: link.design.componentHistories,
            componentSections: link.design.componentSections,
        }, crew);
        return { link, own, components: new Set(design.components.slice(link.first, link.first + link.count)) };
    });
    const rollback = async (count) => {
        const done = design.timeline.slice(0, count);
        const bodies = [];
        const replaced = new Set();
        const notes = [];
        for (const [k, { link, own, components }] of parts.entries()) {
            const inserted = done.some((step) => step.link === k && !step.linked);
            const steps = done.filter((step) => step.link === k && step.linked).length;
            const mine = (body) => [...components].some((component) => component.bodies.includes(body));
            if (!inserted) {
                for (const component of components) for (const body of component.bodies) replaced.add(body);
                continue;
            }
            if (steps >= (link.design.timeline || []).length || !own) continue;
            const state = await own.rollback(steps);
            if (!state.bodies) { if (state.note) notes.push(state.note); continue; }
            for (const { component, body } of state.bodies) bodies.push({ component: component + link.first, body });
            for (const component of components) for (const body of component.bodies) if (state.replaces(body) || mine(body)) replaced.add(body);
            if (state.note) notes.push(state.note);
        }
        return { bodies, replaces: (body) => replaced.has(body), note: notes[0] || null };
    };
    return {
        size: parts.reduce((sum, { own }) => sum + (own?.size || 0), 0),
        rollback,
        // Which of its own steps each is at isn't worked out: its last but
        // one is where most of the timeline finds it.
        open: async () => {
            const each = await Promise.all(parts.map(({ own }) => own?.open().catch((error) => { if (error.stopped) throw error; return null; })));
            return () => each.forEach((meshAhead, k) => meshAhead?.(likely((parts[k].link.design.timeline || []).length).slice(0, 1)));
        },
    };
}

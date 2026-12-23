// Which faces are beside each, over an edge. `edgesOf` says which edges each
// face has.
export function facesBeside(edgesOf) {
    const facesOf = new Map();
    edgesOf.forEach((edges, face) => { for (const edge of edges) { const own = facesOf.get(edge); if (own) own.push(face); else facesOf.set(edge, [face]); } });
    return edgesOf.map((edges, face) => {
        const beside = new Set();
        for (const edge of edges) for (const other of facesOf.get(edge)) if (other !== face) beside.add(other);
        return [...beside];
    });
}

// Shares out a solid's faces among parts, each of faces next to each other,
// so that few faces are at the edge of one. `weights` says how much work each
// face is and `next` which are beside it. Gives a list of
// { own, around, weight }: places of the part's faces, in order, and of the
// others that touch those along an edge, but for those that `skip` says don't
// matter there, `weight` counting both. Gives none
// where not all faces hang together: OpenCascade would make several shells.
export function shareOut(weights, next, size, skip = []) {
    const reached = new Set([0]);
    for (const face of reached) for (const other of next[face]) reached.add(other);
    if (reached.size < weights.length) return [];
    const partOf = new Int32Array(weights.length).fill(-1);
    const parts = [];
    // Each part grows from the first face that is in none, outwards.
    for (let from = 0; from < weights.length; from++) {
        if (partOf[from] >= 0) continue;
        const part = { own: [from], weight: weights[from] };
        partOf[from] = parts.length;
        for (let k = 0; k < part.own.length && part.weight < size; k++) {
            for (const face of next[part.own[k]]) {
                if (partOf[face] >= 0 || part.weight >= size) continue;
                partOf[face] = parts.length;
                part.own.push(face);
                part.weight += weights[face];
            }
        }
        parts.push(part);
    }
    // What is left between larger parts joins the lightest one beside it.
    for (const [k, part] of [...parts.entries()].sort((a, b) => a[1].weight - b[1].weight)) {
        if (part.weight > size / 3) break;
        const beside = new Set(part.own.flatMap((face) => next[face].map((other) => partOf[other])));
        beside.delete(k);
        const into = [...beside].sort((a, b) => parts[a].weight - parts[b].weight)[0];
        if (into === undefined) continue;
        for (const face of part.own) { partOf[face] = into; parts[into].own.push(face); }
        parts[into].weight += part.weight;
        part.own = [];
        part.weight = 0;
    }
    return parts.filter((part) => part.own.length).map(({ own, weight }) => {
        const mine = new Set(own);
        const around = [...new Set(own.flatMap((face) => next[face]))].filter((face) => !mine.has(face) && !skip[face]).sort((a, b) => a - b);
        return { own: own.sort((a, b) => a - b), around, weight: weight + around.reduce((sum, face) => sum + weights[face], 0) };
    });
}

// The faces up to `rings` steps away from `own`, going from face to face.
export function ringsAround(own, next, rings) {
    const reached = new Set(own);
    for (let ring = 0; ring < rings; ring++) for (const face of [...reached]) for (const other of next[face]) reached.add(other);
    return [...reached].filter((face) => !own.includes(face)).sort((a, b) => a - b);
}

// Shares out the things in `order`, a list in which some come up again and
// again, among `many` sets of about as many places in it. Two next to each
// other always have a set in common, so that the order of the whole can be told
// from that of each. `groupOf` says what a thing goes by; the sets hold those.
export function overlapping(order, groupOf, many) {
    const groups = order.map(groupOf);
    const times = new Map();
    for (const group of groups) times.set(group, (times.get(group) || 0) + 1);
    const sets = [];
    const homes = new Map();
    let room = 0;
    for (const group of groups) {
        if (homes.has(group)) continue;
        if (room <= 0) { sets.push(new Set()); room = groups.length / many; }
        homes.set(group, new Set([sets.length - 1]));
        sets.at(-1).add(group);
        room -= times.get(group);
    }
    for (let k = 1; k < groups.length; k++) {
        const [a, b] = [groups[k - 1], groups[k]];
        if ([...homes.get(a)].some((home) => homes.get(b).has(home))) continue;
        const [rare, common] = times.get(a) < times.get(b) ? [a, b] : [b, a];
        const [home] = homes.get(common);
        homes.get(rare).add(home);
        sets[home].add(rare);
    }
    const largest = Math.max(...sets.map((set) => [...set].reduce((sum, group) => sum + times.get(group), 0)));
    return largest < 0.75 * groups.length ? sets : [new Set(groups)];
}

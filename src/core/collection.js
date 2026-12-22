// A collection: several files or parts that open one at a time, such as an
// archive's files.

// The readers take a buffer of their own.
const bufferOf = (bytes) => (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer);

// The entry to show straight away, or null when nothing stands out.
//
// An assembly is the whole design, so it comes first. With several, the one
// in the fewest folders, and of those the biggest, since it carries the
// meshes of everything under it. Otherwise one model is what the archive is
// for; a drawing beside it doesn't change that. Nor does an export beside the
// design it came from: one native file comes before exchange files, and one
// of those before meshes. A drawing or G-code is only picked when it is alone.
export function suggest(entries) {
    const can = entries.filter((entry) => entry.format && !entry.encrypted);
    const of = (...tiers) => can.filter((entry) => tiers.includes(entry.format.tier));
    const depth = (entry) => entry.path.split('/').length;
    const assemblies = of('assembly').sort((a, b) => depth(a) - depth(b) || b.size - a.size);
    if (assemblies.length) return assemblies[0];
    for (const tier of ['native', 'exchange', 'mesh']) {
        const these = of(tier);
        if (these.length) return these.length === 1 ? these[0] : null;
    }
    const others = of('secondary');
    return others.length === 1 ? others[0] : null;
}

// Fills in what each entry is and how to open it. `formatOf(name)` says which
// format reads a name; `open(source, options)` opens it.
export function collection(answer, { formatOf, open }) {
    const entries = answer.entries.map((entry) => ({ ...entry, name: entry.name ?? entry.path.split('/').pop(), format: entry.format ?? formatOf(entry.path) }));
    // Another file in the collection by name, wherever it is, for an
    // assembly's parts: the one in the asking file's own folder first, then
    // any. Matched without case, as Windows does.
    const siblingOf = (entry) => async (name) => {
        const wanted = name.toLowerCase();
        const folder = entry.path.slice(0, entry.path.lastIndexOf('/') + 1).toLowerCase();
        const these = entries.filter((other) => !other.encrypted && other.bytes && other.path.split('/').pop().toLowerCase() === wanted);
        const found = these.find((other) => other.path.toLowerCase() === folder + wanted) || these[0];
        return found ? bufferOf(await found.bytes()) : null;
    };
    for (const entry of entries) {
        entry.open = (options = {}) => {
            if (entry.source) return open(entry.source, options);
            return open(async (progress) => {
                progress({ stage: 'unpacking', name: entry.name });
                return bufferOf(await entry.bytes());
            }, { name: entry.name, sibling: siblingOf(entry), ...options });
        };
    }
    // A format can say itself which of its entries comes first.
    const suggested = answer.suggested === undefined ? suggest(entries) : entries[answer.entries.indexOf(answer.suggested)] ?? null;
    return { ...answer, entries, suggested };
}

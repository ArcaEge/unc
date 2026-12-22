// Archives (.zip): a collection of files, each opened by its own format.

import { extensionOf } from '../../core/names.js';
import { listZip, unzipEntry } from '../../core/zip.js';

// What zipping on a Mac or Windows adds that nobody uploaded on purpose.
// (macOS's ._name files are its own notes on a file, not the file.)
const CLUTTER = /(^|\/)(__MACOSX\/|\.DS_Store$|\._[^/]*$|Thumbs\.db$|desktop\.ini$)/i;

// A project zipped twice (or with its source zipped inside) is one tree: an
// archive inside is opened like a folder, one level deep, when they aren't
// too big, together, to unpack in the page.
const INNER_LIMIT = 256 * 1048576;
async function withInnerArchives(entries) {
    const out = new Map();
    let budget = INNER_LIMIT;
    for (const [path, entry] of entries) {
        if (extensionOf(path) !== '.zip' || entry.encrypted || entry.size > budget || CLUTTER.test(path)) {
            out.set(path, entry);
            continue;
        }
        budget -= entry.size;
        try {
            const inner = listZip(await unzipEntry(entry));
            for (const [name, item] of inner) out.set(`${path}/${name}`, item);
        } catch {
            out.set(path, entry);
        }
    }
    return out;
}

export const zip = {
    id: 'zip',
    extensions: { '.zip': { label: 'Zip', tier: 'collection' } },
    async open({ buffer }) {
        const all = await withInnerArchives(listZip(new Uint8Array(buffer)));
        return {
            kind: 'collection',
            entries: [...all].filter(([path]) => !CLUTTER.test(path)).map(([path, entry]) => ({
                path,
                size: entry.size,
                encrypted: Boolean(entry.encrypted),
                bytes: () => unzipEntry(entry),
            })),
        };
    },
};

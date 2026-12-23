// A STEP file's records and what refers to what, read straight from its
// bytes: a big file has millions of records, so they are kept as places in
// the file and not as objects.
//
// The data section is a list of records, `#12=CIRCLE('',#13,2.5);`. One of
// several kinds at once is written `#12=(LENGTH_UNIT()NAMED_UNIT(*));`. A
// record may be spread over lines and hold comments, and its strings may hold
// anything, with a quote written twice.

const HASH = 35;
const QUOTE = 39;
const OPEN = 40;
const CLOSE = 41;
const STAR = 42;
const COMMA = 44;
const SLASH = 47;
const SEMICOLON = 59;
const EQUALS = 61;

const isDigit = (c) => c >= 48 && c <= 57;
const isWord = (c) => (c >= 65 && c <= 90) || c === 95 || isDigit(c) || (c >= 97 && c <= 122);

// The largest record number that OpenCascade, which counts in 32 bits, reads.
export const LARGEST_ID = 0x7fffffff;
const NOWHERE = 0xffffffff;

// A list of numbers that grows.
function growing(Type, size) {
    let list = new Type(size);
    return {
        get list() { return list; },
        room(count) {
            if (count <= list.length) return;
            const larger = new Type(Math.max(count, Math.ceil(list.length * 1.6)));
            larger.set(list);
            list = larger;
        },
    };
}

// Where the bytes of `word` next are, from `from`, or -1.
function find(bytes, word, from, to = bytes.length) {
    const first = word.charCodeAt(0);
    for (let at = bytes.indexOf(first, from); at >= 0 && at + word.length <= to; at = bytes.indexOf(first, at + 1)) {
        let k = 1;
        while (k < word.length && bytes[at + k] === word.charCodeAt(k)) k++;
        if (k === word.length) return at;
    }
    return -1;
}

// Past the string, the "binary" or the comment that starts at `at`, or `at`
// itself where none does.
function past(bytes, at, end) {
    const c = bytes[at];
    if (c === QUOTE || c === 34) {
        const close = bytes.indexOf(c, at + 1);
        return close < 0 || close >= end ? end : close + 1;
    }
    if (c === SLASH && bytes[at + 1] === STAR) {
        const close = find(bytes, '*/', at + 2, end);
        return close < 0 ? end : close + 2;
    }
    return at;
}

// Reads the file's records. Gives null where the file isn't laid out as
// expected, for OpenCascade to try by itself. `progress(share)` is told how
// far it is, from 0 to 1.
//
// { bytes, count, header, ids, starts, ends, kinds, names, refsFrom, refs, indexOf }:
// a record is known by its place in the file, counted from 0. `starts` and
// `ends` are around what it says (from after the `=` to before the `;`),
// `kinds` its kind, as a place in `names` (several kinds at once are joined
// by spaces, in order), and what it refers to is in `refs` from its
// `refsFrom` to the next one's: records' places again, or -1 for one that
// isn't there.
export function readGraph(bytes, progress = () => {}) {
    const headerEnd = find(bytes, 'ENDSEC', 0, Math.min(bytes.length, 1 << 20));
    if (headerEnd < 0) return null;
    let at = headerEnd + 6;
    const total = bytes.length;
    const skip = () => {
        while (at < total) {
            if (bytes[at] <= 32) { at++; continue; }
            const next = bytes[at] === SLASH ? past(bytes, at, total) : at;
            if (next === at) return;
            at = next;
        }
    };
    const word = () => {
        const from = at;
        while (at < total && isWord(bytes[at])) at++;
        return String.fromCharCode(...bytes.subarray(from, Math.min(at, from + 100)));
    };
    skip();
    if (bytes[at] === SEMICOLON) at++;
    skip();
    if (word() !== 'DATA') return null;
    skip();
    if (bytes[at] !== SEMICOLON) return null;
    at++;

    const idList = growing(Uint32Array, 1 << 14);
    const startList = growing(Uint32Array, 1 << 14);
    const endList = growing(Uint32Array, 1 << 14);
    const kindList = growing(Uint16Array, 1 << 14);
    const fromList = growing(Uint32Array, 1 << 14);
    const refList = growing(Uint32Array, 1 << 16);
    let [ids, starts, ends, kinds, refsFrom, refs] = [idList, startList, endList, kindList, fromList, refList].map((one) => one.list);
    let count = 0;
    let refCount = 0;
    let largest = 0;
    const names = [];
    const known = new Map();
    const kindOf = (name) => {
        let kind = known.get(name);
        if (kind === undefined) { kind = names.length; names.push(name); known.set(name, kind); }
        return kind;
    };
    // Kinds are looked up by a mix of their letters, so that a name is made
    // into text only once.
    const byMix = new Map();
    const same = (name, from) => {
        for (let k = 0; k < name.length; k++) if (bytes[from + k] !== name.charCodeAt(k)) return false;
        return true;
    };
    let told = 0;

    for (;;) {
        skip();
        if (at >= total) return null;
        if (bytes[at] !== HASH) {
            if (word() !== 'ENDSEC') return null;
            break;
        }
        at++;
        let id = 0;
        const digits = at;
        while (isDigit(bytes[at])) { id = id * 10 + bytes[at] - 48; at++; }
        if (at === digits || id > LARGEST_ID) return null;
        skip();
        if (bytes[at] !== EQUALS) return null;
        at++;
        skip();
        if (count + 2 > ids.length) {
            for (const one of [idList, startList, endList, kindList, fromList]) one.room(count + 2);
            [ids, starts, ends, kinds, refsFrom] = [idList, startList, endList, kindList, fromList].map((one) => one.list);
        }
        const start = at;
        ids[count] = id;
        starts[count] = start;
        refsFrom[count] = refCount;
        if (id > largest) largest = id;

        let mix = 0;
        let c = bytes[at];
        while (isWord(c)) { mix = (Math.imul(mix, 31) + c) | 0; c = bytes[++at]; }
        const several = at === start;
        if (several && c !== OPEN) return null;
        if (!several) {
            const kind = byMix.get(mix);
            if (kind !== undefined && names[kind].length === at - start && same(names[kind], start)) kinds[count] = kind;
            else {
                if (at - start > 200) return null;
                kinds[count] = kindOf(String.fromCharCode(...bytes.subarray(start, at)));
                byMix.set(mix, kinds[count]);
            }
        }
        // The rest of the record: only references, strings, comments and its
        // end matter.
        let depth = 0;
        const parts = several ? [] : null;
        for (;;) {
            c = bytes[at];
            if (c === HASH) {
                let ref = 0;
                c = bytes[++at];
                while (c >= 48 && c <= 57) { ref = ref * 10 + c - 48; c = bytes[++at]; }
                if (refCount === refs.length) { refList.room(refCount + 1); refs = refList.list; }
                refs[refCount++] = ref > LARGEST_ID ? NOWHERE : ref;
            } else if (c === SEMICOLON) {
                break;
            } else if (c === QUOTE || c === 34 || c === SLASH) {
                const next = past(bytes, at, total);
                at = next === at ? at + 1 : next;
            } else if (c === undefined) {
                return null;
            } else if (several) {
                if (c === OPEN) { depth++; at++; }
                else if (c === CLOSE) { depth--; at++; }
                else if (depth === 1 && isWord(c)) parts.push(word());
                else at++;
            } else {
                at++;
            }
        }
        if (several) kinds[count] = kindOf(parts.join(' '));
        if (names.length > 0xffff) return null;
        ends[count] = at;
        at++;
        count++;
        if (at - told > total / 50) { told = at; progress(at / total); }
    }
    // More records in a second data section are more than is understood here.
    at++;
    skip();
    if (bytes[at] === 68) return null;
    refsFrom[count] = refCount;

    // From records' numbers to their places.
    let indexOf;
    if (largest < Math.max(1 << 20, count * 8)) {
        const places = new Int32Array(largest + 1).fill(-1);
        for (let k = 0; k < count; k++) {
            if (places[ids[k]] >= 0) return null;
            places[ids[k]] = k;
        }
        indexOf = (id) => (id <= largest ? places[id] : -1);
    } else {
        const places = new Map();
        for (let k = 0; k < count; k++) places.set(ids[k], k);
        if (places.size !== count) return null;
        indexOf = (id) => places.get(id) ?? -1;
    }
    const targets = new Int32Array(refCount);
    for (let k = 0; k < refCount; k++) targets[k] = indexOf(refs[k]);
    return {
        bytes, count, largest, names, indexOf,
        header: bytes.subarray(0, headerEnd),
        ids: ids.slice(0, count), starts: starts.slice(0, count), ends: ends.slice(0, count), kinds: kinds.slice(0, count),
        refsFrom: refsFrom.slice(0, count + 1), refs: targets,
    };
}

const latin = new TextDecoder('latin1');
// What a record says, as text.
export const textOf = (graph, k) => latin.decode(graph.bytes.subarray(graph.starts[k], graph.ends[k]));

// A record's values as a list: numbers, '#12' as { ref: 12 }, lists as lists,
// strings and enumerations as { text }, a value with its kind (as in
// `LENGTH_MEASURE(1.)`) as { kind, values }, and `$` and `*` as null. A record
// of several kinds gives one { kind, values } for each.
export function valuesOf(text) {
    let at = 0;
    const skip = () => { while (at < text.length) { if (text.charCodeAt(at) <= 32) at++; else if (text.startsWith('/*', at)) { const end = text.indexOf('*/', at + 2); at = end < 0 ? text.length : end + 2; } else return; } };
    const list = () => {
        const out = [];
        at++;
        for (;;) {
            skip();
            if (at >= text.length) return out;
            const c = text[at];
            if (c === ')') { at++; return out; }
            if (c === ',') { at++; continue; }
            out.push(value());
        }
    };
    const value = () => {
        const c = text[at];
        if (c === '(') return list();
        if (c === "'") {
            const from = ++at;
            for (;;) {
                const end = text.indexOf("'", at);
                if (end < 0) { at = text.length; break; }
                at = end + 1;
                if (text[at] !== "'") break;
                at++;
            }
            return { text: text.slice(from, at - 1).replace(/''/g, "'") };
        }
        const from = at;
        while (at < text.length && !/[\s,()']/.test(text[at]) && !text.startsWith('/*', at)) at++;
        if (at === from) { at++; return null; }
        const token = text.slice(from, at);
        if (token[0] === '#') return { ref: Number(token.slice(1)) };
        if (token === '$' || token === '*') return null;
        if (/^[-+\d.]/.test(token) && !/^\.[A-Z]/i.test(token)) return Number(token);
        if (token[0] === '.') return { text: token };
        skip();
        return text[at] === '(' ? { kind: token, values: list() } : { text: token };
    };
    skip();
    if (text[at] === '(') return list();
    const whole = value();
    return whole?.values || [];
}

// The record's text without the references that `gone(place)` says are no
// longer there, or null where it can't do without one: only a list can.
export function without(graph, k, gone) {
    const { bytes, starts, ends, indexOf } = graph;
    const end = ends[k];
    // The lists that are open, each with where it is in `out`, and how many
    // things it has left.
    const lists = [];
    const out = [];
    const own = bytes[starts[k]] === OPEN ? 2 : 1;
    let piece = starts[k];
    const flush = (to) => { if (to > piece) out.push(latin.decode(bytes.subarray(piece, to))); };
    // Whether the list's last value was left out, and its comma with it.
    let at = starts[k];
    while (at < end) {
        const next = past(bytes, at, end);
        const c = bytes[at];
        if (next !== at) { if (c !== SLASH && lists.length) lists.at(-1).left++; at = next; continue; }
        if (c === OPEN) { if (lists.length) lists.at(-1).left++; lists.push({ left: 0, had: 0 }); at++; continue; }
        if (c === CLOSE) {
            const { left, had } = lists.pop() || {};
            if (had && !left) return null;
            at++;
            continue;
        }
        if (c !== HASH) {
            if (c > 32 && c !== COMMA && lists.length) lists.at(-1).left++;
            at++;
            continue;
        }
        let ref = 0;
        let to = at + 1;
        while (isDigit(bytes[to])) ref = ref * 10 + bytes[to++] - 48;
        const place = indexOf(ref);
        if (place >= 0 && !gone(place)) { lists.at(-1).left++; at = to; continue; }
        if (place < 0) { at = to; lists.at(-1).left++; continue; }
        if (lists.length <= own) return null;
        lists.at(-1).had = 1;
        // Its comma goes too: the one after it, or before it at the end.
        flush(at);
        let after = to;
        while (after < end && bytes[after] <= 32) after++;
        if (bytes[after] === COMMA) after++;
        else if (lists.at(-1).left) {
            const said = out.join('').replace(/,\s*$/, '');
            out.length = 0;
            out.push(said);
        }
        piece = after;
        at = after;
    }
    flush(end);
    return out.join('');
}

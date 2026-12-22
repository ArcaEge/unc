// What a STEP or IGES file's header says about it.

// A STEP string's escapes for letters beyond ASCII: \X2\…\X0\ (UTF-16
// in hex), \X4\…\X0\ (UTF-32), \X\hh (one Latin-1 byte), \S\c (the
// letter 128 above c) and \\ for a backslash, read left to right so an
// escaped backslash is never the start of another escape.
export function stepText(value) {
    if (!value || !value.includes('\\')) return value;
    return value.replace(/\\\\|\\X2\\((?:[0-9A-F]{4})+)\\X0\\|\\X4\\((?:[0-9A-F]{8})+)\\X0\\|\\X\\([0-9A-F]{2})|\\S\\(.)/gi, (match, utf16, utf32, byte, high) => {
        if (match === '\\\\') return '\\';
        if (utf16) return String.fromCharCode(...utf16.match(/.{4}/g).map((h) => parseInt(h, 16)));
        if (utf32) return String.fromCodePoint(...utf32.match(/.{8}/g).map((h) => parseInt(h, 16)));
        if (byte) return String.fromCharCode(parseInt(byte, 16));
        return String.fromCharCode(high.charCodeAt(0) + 128);
    });
}

// What a STEP file's header says about it: FILE_NAME's time stamp, author,
// organisation and the programs that wrote it, and FILE_DESCRIPTION. As
// the file says, so placeholders like 'none' are left out.
export function stepDetails(bytes) {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 65536));
    const header = head.slice(head.indexOf('HEADER;'), head.indexOf('ENDSEC;') + 1 || undefined).replace(/\/\*[\s\S]*?\*\//g, '');
    const strings = (entity) => {
        const at = header.search(new RegExp(`\\b${entity}\\s*\\(`));
        if (at < 0) return [];
        const end = header.indexOf(');', at);
        return [...header.slice(at, end < 0 ? undefined : end).matchAll(/'((?:[^']|'')*)'/g)].map(([, v]) => stepText(v.replace(/''/g, "'")).trim());
    };
    const real = (v) => v && !/^(none|unknown|n\/a|-|\s*)$/i.test(v);
    const [, stamp, ...rest] = strings('FILE_NAME');
    const people = rest.slice(0, -3).filter(real);
    const [preprocessor, system] = rest.slice(-3);
    const description = strings('FILE_DESCRIPTION').filter((v) => real(v) && !/^\d+;\d+$/.test(v));
    const rows = [];
    if (real(stamp)) rows.push(['Created', stamp.replace('T', ' ').replace(/([+-]\d\d:\d\d|Z)$/, ' ($1)')]);
    if (people.length) rows.push(['By', people.join(', ')]);
    if (real(system)) rows.push(['Made with', system]);
    if (real(preprocessor) && preprocessor !== system) rows.push(['Exported by', preprocessor]);
    if (description.length) rows.push(['Description', description.join(', ')]);
    return rows;
}

// What an IGES file's global section says about it: the program that wrote
// it, when, by whom and in what unit. The section is the lines marked G in
// column 73, read as fields that are numbers or counted strings (5Hhello).
export function igesDetails(bytes) {
    const text = new TextDecoder('latin1').decode(bytes.subarray(0, 65536));
    const global = text.split(/\r?\n/).filter((line) => line[72] === 'G').map((line) => line.slice(0, 72)).join('');
    if (!global) return [];
    const fields = [];
    let at = 0;
    let delimiter = ',';
    let record = ';';
    while (at < global.length && fields.length < 26) {
        const counted = /^\s*(\d+)H/.exec(global.slice(at, at + 12));
        let value;
        if (counted) {
            const start = at + counted[0].length;
            value = global.slice(start, start + Number(counted[1]));
            at = start + Number(counted[1]);
        } else {
            let end = at;
            while (end < global.length && global[end] !== delimiter && global[end] !== record) end++;
            value = global.slice(at, end).trim();
            at = end;
        }
        fields.push(value);
        if (fields.length === 1 && value) delimiter = value;
        if (fields.length === 2 && value) record = value;
        if (global[at] === record) break;
        at++;
    }
    const field = (n) => (fields[n - 1] || '').trim();
    const date = (value) => {
        const m = /^(\d{2,4})(\d{2})(\d{2})\.(\d{2})(\d{2})/.exec(value);
        if (!m) return '';
        const year = m[1].length === 2 ? `19${m[1]}` : m[1];
        return `${year}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
    };
    const real = (value) => value && !/^(unknown|none|n\/a)$/i.test(value);
    return [
        ['Created', date(field(18))],
        ['By', field(21)],
        ['Organisation', field(22)],
        ['Made with', field(5)],
        ['Units', field(15)],
    ].filter(([, value]) => real(value));
}

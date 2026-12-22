// Appearances, by the names SolidWorks' library gives them.

// Approximate colours of SolidWorks' library appearances, as they render.
const LIBRARY = [
    [/gold/, [0.85, 0.68, 0.32]], [/brass/, [0.79, 0.64, 0.36]], [/bronze/, [0.69, 0.48, 0.27]],
    [/copper/, [0.78, 0.47, 0.31]], [/platinum/, [0.85, 0.85, 0.83]], [/silver/, [0.82, 0.82, 0.82]],
    [/chrome/, [0.84, 0.86, 0.87]], [/nickel/, [0.71, 0.69, 0.66]], [/titanium/, [0.73, 0.71, 0.68]],
    [/powder ?coat/, [0.85, 0.87, 0.88]], [/alumin/, [0.79, 0.8, 0.82]], [/zinc/, [0.73, 0.75, 0.77]],
    [/lead/, [0.43, 0.44, 0.46]], [/wrought iron|cast iron/, [0.36, 0.36, 0.36]], [/iron/, [0.45, 0.45, 0.45]],
    [/stainless|steel/, [0.66, 0.68, 0.7]], [/rubber/, [0.15, 0.15, 0.15]], [/glass/, [0.75, 0.85, 0.9]],
    [/wood|oak|maple|pine|walnut/, [0.6, 0.44, 0.27]],
    [/red/, [0.75, 0.22, 0.17]], [/orange/, [0.9, 0.49, 0.13]], [/yellow/, [0.88, 0.69, 0.17]],
    [/green/, [0.23, 0.56, 0.29]], [/blue/, [0.18, 0.44, 0.71]], [/purple|violet/, [0.5, 0.3, 0.6]],
    [/pink/, [0.9, 0.55, 0.65]], [/brown/, [0.45, 0.3, 0.18]], [/black/, [0.17, 0.17, 0.17]],
    [/white/, [0.95, 0.95, 0.95]], [/light grey|light gray/, [0.81, 0.82, 0.83]], [/dark grey|dark gray/, [0.35, 0.36, 0.37]],
    [/grey|gray/, [0.6, 0.61, 0.63]],
];

// Every appearance in `bytes` between `from` and `to`, in order: where it
// is and its colour. Each is a length-prefixed UTF-16 path ending in .p2m,
// followed by an RGB colour, which is the one used for a plain colour
// (color.p2m) and a tint otherwise.
export function appearances(bytes, from = 0, to = bytes.length) {
    const out = [];
    for (let at = bytes.indexOf(0x2e, from); at >= 0 && at + 8 <= to; at = bytes.indexOf(0x2e, at + 1)) {
        if (bytes[at] !== 0x2e || bytes[at + 2] !== 0x70 || bytes[at + 4] !== 0x32 || bytes[at + 6] !== 0x6d
            || bytes[at + 1] || bytes[at + 3] || bytes[at + 5] || bytes[at + 7]) continue;
        const end = at + 8;
        // Walk back over the path to its start.
        let start = at;
        while (start >= 2 && bytes[start - 1] === 0 && bytes[start - 2] >= 0x20 && bytes[start - 2] < 0x7f) start -= 2;
        let path = '';
        for (let k = start; k < end; k += 2) path += String.fromCharCode(bytes[k]);
        const name = path.split(/[\\/]/).pop().replace(/\.p2m$/i, '').toLowerCase();
        const tint = end + 3 <= bytes.length ? [bytes[end] / 255, bytes[end + 1] / 255, bytes[end + 2] / 255] : null;
        const known = LIBRARY.find(([test]) => test.test(name));
        out.push({ at: start, name, rgb: name === 'color' && tint ? tint : known ? known[1] : null });
        at = end - 1;
    }
    return out;
}

// Sliced G-code: the path the nozzle prints, as lines.

import { design } from '../../core/bodies.js';

// Past this many extruding moves the rest of the print is left out: a page
// can draw this many lines, and the first layers show the part well enough.
const GCODE_MOVES = 1500000;

// A sliced print's G-code as the path the nozzle prints (extruding moves
// only, no travel), in centimetres, one sketch-like outline that the viewer
// draws; and what the slicer's comments say about the print.
const AXIS = Object.fromEntries(['X', 'Y', 'Z', 'E', 'I', 'J'].map((a) => [a, new RegExp(`${a}(-?[\\d.]+)`)]));
// What each slicer calls a kind of printing move, as one plain name: Cura's
// ;TYPE:WALL-OUTER, PrusaSlicer's ;TYPE:External perimeter and Bambu
// Studio's or Orca's ; FEATURE: Outer wall are all the outer wall.
const GCODE_KINDS = [
    [/^(wall-outer|external perimeter|outer wall|outer perimeter)$/i, 'Outer wall', 0xd9534f],
    [/^(wall-inner|perimeter|inner wall|inner perimeter)$/i, 'Inner walls', 0xe8a33d],
    [/^(overhang perimeter|overhang wall)$/i, 'Overhangs', 0x3c78d8],
    [/^(skin|solid infill|top solid infill|top surface|bottom surface|internal solid infill|bridge infill|internal bridge|bridge|solid layer)$/i, 'Top and bottom', 0x8e5bd0],
    [/^(fill|internal infill|sparse infill|infill|gap fill|gap infill)$/i, 'Infill', 0xc7a43a],
    [/^(support|support material|support-interface|support material interface|support interface|support transition|dense support)$/i, 'Support', 0x3aa37a],
    [/^(skirt|skirt\/brim|brim|skirt-brim)$/i, 'Skirt and brim', 0x7a8796],
    [/^(prime-tower|wipe tower|prime tower)$/i, 'Prime tower', 0x5aa0b8],
];
const GCODE_OTHER = 0x2a7fd4;
function gcodeKind(name) {
    for (const [pattern, label, color] of GCODE_KINDS) if (pattern.test(name)) return [label, color];
    const label = name.replace(/[-_]+/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()).slice(0, 40);
    return [label, GCODE_OTHER];
}

export function readGcodeFile(buffer) {
    const text = new TextDecoder().decode(new Uint8Array(buffer));
    let lines = new Float32Array(Math.min(GCODE_MOVES, Math.max(4096, Math.ceil(text.length / 12))) * 6);
    let n = 0;
    let x = 0; let y = 0; let z = 0; let e = 0;
    let relative = false; let relativeE = false; let scale = 0.1;
    let cut = false;
    const comments = [];
    // The kind of move each printed segment is, when the slicer says.
    let kinds = new Uint8Array(lines.length / 6);
    const kindNames = [];
    const kindIndex = new Map();
    let kind = 0;
    const kindOf = (name) => {
        const [label, color] = gcodeKind(name);
        if (!kindIndex.has(label)) {
            if (kindNames.length >= 250) return kind - 1;
            kindIndex.set(label, kindNames.length);
            kindNames.push([label, color]);
        }
        return kindIndex.get(label);
    };
    // Layers, from the slicer's own layer-change comments where it writes
    // them (PrusaSlicer, Orca and Bambu ;LAYER_CHANGE, Cura ;LAYER:), else
    // from the nozzle rising at least 0.05 mm between printing moves (so a
    // vase-mode spiral isn't a layer per move).
    // Counted by kind of marker, since a slicer may write two kinds.
    const marked = [0, 0, 0, 0];
    let risen = 0;
    let layerZ = -Infinity;
    let at = 0;
    while (at < text.length) {
        let end = text.indexOf('\n', at);
        if (end < 0) end = text.length;
        const raw = text.slice(at, end);
        at = end + 1;
        const semi = raw.indexOf(';');
        if (semi >= 0) {
            // PrusaSlicer and Orca ;LAYER_CHANGE, Cura ;LAYER:, Bambu Studio
            // ; CHANGE_LAYER, Simplify3D ; layer 2, Z = 0.4.
            if (raw.startsWith(';LAYER_CHANGE')) marked[0]++;
            else if (raw.startsWith(';LAYER:')) marked[1]++;
            else if (/^;\s*CHANGE_LAYER\b/.test(raw)) marked[2]++;
            else if (/^;\s*layer \d+, Z\s*=/.test(raw)) marked[3]++;
            // Simplify3D writes "; feature outer perimeter", with no colon.
            const typed = /^;\s*(?:TYPE|FEATURE)\s*:\s*(.+?)\s*$/i.exec(raw) || /^;\s*feature\s+(.+?)\s*$/.exec(raw);
            if (typed && semi === 0) kind = kindOf(typed[1]) + 1;
            if (comments.length < 2000) comments.push(raw.slice(semi + 1).trim());
        }
        // A line number (N12) and checksum (*34) a printer host adds go.
        const code = (semi >= 0 ? raw.slice(0, semi) : raw).replace(/\*.*$/, '').trim().toUpperCase().replace(/^N\d+\s*/, '');
        if (!code) continue;
        const word = code.split(/\s+/)[0];
        // G90 and G91 set X, Y and Z only: slicers set the extruder's mode
        // once with M82 or M83 and switch G90 and G91 around it.
        if (word === 'G90') { relative = false; continue; }
        if (word === 'G91') { relative = true; continue; }
        if (word === 'M82') { relativeE = false; continue; }
        if (word === 'M83') { relativeE = true; continue; }
        if (word === 'G20') { scale = 2.54; continue; }
        if (word === 'G21') { scale = 0.1; continue; }
        if (word === 'G92') { const m = /E(-?[\d.]+)/.exec(code); if (m) e = +m[1]; continue; }
        if (!/^G0?[0-3]$/.test(word)) continue;
        const value = (axis) => { const m = AXIS[axis].exec(code); return m ? +m[1] : null; };
        const nx = value('X'); const ny = value('Y'); const nz = value('Z'); const ne = value('E');
        const tx = nx === null ? x : relative ? x + nx : nx;
        const ty = ny === null ? y : relative ? y + ny : ny;
        const tz = nz === null ? z : relative ? z + nz : nz;
        let extrudes = false;
        if (ne !== null) {
            extrudes = relativeE ? ne > 0 : ne > e;
            e = relativeE ? e + ne : ne;
        }
        // An arc (G2 clockwise, G3 anticlockwise) around the centre I, J
        // from its start, as short pieces; a full circle ends where it began.
        const points = [[tx, ty, tz]];
        const ci = value('I'); const cj = value('J');
        if ((word === 'G2' || word === 'G02' || word === 'G3' || word === 'G03') && (ci !== null || cj !== null)) {
            const cx = x + (ci || 0); const cy = y + (cj || 0);
            const r = Math.hypot(x - cx, y - cy);
            const a0 = Math.atan2(y - cy, x - cx);
            let sweep = Math.atan2(ty - cy, tx - cx) - a0;
            const clockwise = word === 'G2' || word === 'G02';
            if (clockwise && sweep >= 0) sweep -= 2 * Math.PI;
            if (!clockwise && sweep <= 0) sweep += 2 * Math.PI;
            const pieces = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 24)));
            points.length = 0;
            for (let k = 1; k <= pieces; k++) {
                const a = a0 + (sweep * k) / pieces;
                points.push(k === pieces ? [tx, ty, tz] : [cx + r * Math.cos(a), cy + r * Math.sin(a), z + ((tz - z) * k) / pieces]);
            }
        }
        if (extrudes && tz * scale > layerZ + 0.005) { risen++; layerZ = tz * scale; }
        let [px, py, pz] = [x, y, z];
        for (const [qx, qy, qz] of points) {
            if (extrudes && !cut && (qx !== px || qy !== py)) {
                if (n + 6 > lines.length && lines.length < GCODE_MOVES * 6) {
                    const bigger = new Float32Array(Math.min(GCODE_MOVES * 6, lines.length * 2));
                    bigger.set(lines);
                    lines = bigger;
                    const more = new Uint8Array(bigger.length / 6);
                    more.set(kinds);
                    kinds = more;
                }
                if (n + 6 > lines.length) cut = true;
                else {
                    lines.set([px * scale, py * scale, pz * scale, qx * scale, qy * scale, qz * scale], n);
                    kinds[n / 6] = kind;
                    n += 6;
                }
            }
            [px, py, pz] = [qx, qy, qz];
        }
        x = tx; y = ty; z = tz;
    }
    if (!n) throw new Error('it has no printing moves');
    // PrusaSlicer and others write their summary at the end.
    for (const line of text.slice(-131072).split('\n')) {
        const semi = line.indexOf(';');
        if (semi >= 0) comments.push(line.slice(semi + 1).trim());
    }
    const details = gcodeDetails(comments);
    const layers = Math.max(...marked) || risen;
    // One drawing for each kind of move, in its own colour, so supports or
    // infill can be hidden; moves before the first kind is named go with
    // the rest under Other.
    const segments = n / 6;
    const counts = new Uint32Array(kindNames.length + 1);
    for (let k = 0; k < segments; k++) counts[kinds[k]]++;
    let sketches;
    if (kindNames.length < 2 && counts[0] === 0 || kindNames.length === 0) {
        sketches = [{ name: cut ? 'Toolpath (first part)' : 'Toolpath', lines: lines.slice(0, n), lineStarts: [0] }];
    } else {
        const parts = [...counts].map((count) => ({ lines: new Float32Array(count * 6), at: 0 }));
        for (let k = 0; k < segments; k++) {
            const part = parts[kinds[k]];
            part.lines.set(lines.subarray(k * 6, k * 6 + 6), part.at);
            part.at += 6;
        }
        sketches = parts.map((part, k) => (counts[k] ? {
            name: k ? kindNames[k - 1][0] : 'Other moves',
            color: k ? kindNames[k - 1][1] : GCODE_OTHER,
            lines: part.lines,
            lineStarts: [0],
        } : null)).filter(Boolean);
        if (cut) sketches.forEach((sketch) => { sketch.name += ' (first part)'; });
    }
    return {
        ...design([]),
        components: [{ name: null, bodies: [], hidden: [], sketches }],
        sketchFolder: 'Toolpaths',
        details,
        summary: [`${layers} layer${layers === 1 ? '' : 's'}`, details.find(([label]) => label === 'Print time')?.[1]].filter(Boolean).join(' · '),
    };
}

// What PrusaSlicer, Cura, Bambu Studio, Orca and others write about the
// print in their comments: who sliced it, how long it takes, what it uses.
function gcodeDetails(comments) {
    const find = (pattern) => { for (const c of comments) { const m = pattern.exec(c); if (m) return m[1].trim(); } return null; };
    const seconds = (value) => {
        const minutes = Math.round(Number(value) / 60);
        const h = Math.floor(minutes / 60); const m = minutes % 60;
        return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`;
    };
    // "1d 2h 3m 4s" as the slicers write it, read back into seconds.
    const spelled = (value) => {
        if (!value || !/^\s*(\d+\s*[dhms]\s*)+$/i.test(value)) return value;
        const unit = { d: 86400, h: 3600, m: 60, s: 1 };
        return seconds([...value.matchAll(/(\d+)\s*([dhms])/gi)].reduce((t, [, n, u]) => t + Number(n) * unit[u.toLowerCase()], 0));
    };
    const cura = find(/^TIME:(\d+)/);
    const rows = [
        ['Sliced with', find(/^generated by (.+?)(?: on .*)?$/i) || find(/^Generated with (.+)$/) || find(/^(BambuStudio [\d.]+)/) || find(/^(OrcaSlicer [\d.]+)/)],
        ['Print time', spelled(find(/total estimated time:\s*([^;]+)/i) || find(/^estimated printing time \(normal mode\)\s*=\s*(.+)$/i)
            // Simplify3D: "Build time: 1 hours 5 minutes".
            || find(/^Build time:\s*(.+)$/i)?.replace(/\b(day|hour|minute|second)s?\b/gi, (w) => w[0].toLowerCase())) || (cura ? seconds(cura) : null)],
        ['Filament', find(/^filament used \[g\]\s*=\s*(.+)$/i)?.replace(/^([\d.]+)$/, '$1 g') || find(/^Filament used:\s*(.+)$/) || find(/^Plastic weight:\s*(.+)$/i)],
        ['Material', find(/^filament_type\s*=\s*(.+)$/) || find(/^MATERIAL:(.+)$/)],
        ['Layer height', find(/^layer_height\s*=\s*(.+)$/)?.replace(/^([\d.]+)$/, '$1 mm') || find(/^Layer height:\s*(.+)$/)?.replace(/^([\d.]+)$/, '$1 mm')],
    ];
    return rows.filter(([, v]) => v);
}

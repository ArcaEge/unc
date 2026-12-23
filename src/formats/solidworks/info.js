// What the file says about itself, and the picture saved with it.

import { unescape } from '../../core/names.js';
import { listSections, section } from './sections.js';

// The material the part's configuration names, or null where it has none
// ("Material <not specified>").
export function materialOf(xml) {
    const value = xml.match(/Type="ConfigurationManager"[^>]*\bMaterial="([^"]*)"/)?.[1];
    const material = value ? unescape(value).trim() : '';
    return material && !/^Material <not specified>$/i.test(material) ? material : null;
}

// A part or, where the file is one, an assembly (see readSolidWorksAssembly
// for `options`).
// What SolidWorks keeps about the file itself: its length unit and who
// saved it when, from docProps/ISolidWorksInformation.xml.
// SolidWorks' length units (swLengthUnit_e) as the nearest the viewer has.
const SW_LENGTH_UNITS = { 0: 'mm', 1: 'cm', 2: 'cm', 3: 'in', 4: 'in', 5: 'in', 8: 'mm', 9: 'in', 10: 'in' };
export async function fileDetails(sections) {
    const bytes = await section(sections, 'docProps/ISolidWorksInformation.xml');
    if (!bytes) return { unit: null, details: [] };
    const xml = new TextDecoder().decode(bytes);
    const values = new Map();
    for (const [, name, value] of xml.matchAll(/<property name="([^"]*)" pid="\d+"[^>]*>\s*<vt:\w+>([^<]*)<\/vt:\w+>/g)) {
        if (name) values.set(name, unescape(value).trim());
    }
    const detail = (label, key) => (values.get(key) ? [[label, values.get(key)]] : []);
    // "Thursday, November 12, 2026 12:33:18 AM" as "2026-11-12 00:33",
    // the saver's local time as written.
    const when = (label, key) => {
        const raw = values.get(key);
        if (!raw) return [];
        const t = new Date(raw.replace(/^[A-Za-z]+,\s*/, ''));
        if (Number.isNaN(t.getTime())) return [[label, raw]];
        const pad = (n) => String(n).padStart(2, '0');
        return [[label, `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}`]];
    };
    // The file's own custom properties (Description, Part number,
    // Material, ...), where they hold text rather than a link to a value
    // SolidWorks works out ("SW-Mass@...").
    const custom = [];
    const customXml = await section(sections, 'docProps/custom.xml').catch(() => null);
    if (customXml) {
        const xml = new TextDecoder().decode(customXml);
        for (const [, name, value] of xml.matchAll(/<property name="([^"]+)" pid="\d+"[^>]*>\s*<vt:\w+>([^<]*)<\/vt:\w+>/g)) {
            const text = unescape(value).trim();
            if (text && !/^"?SW-[^"]*@/.test(text) && custom.length < 12) custom.push([unescape(name), text]);
        }
    }
    return {
        unit: SW_LENGTH_UNITS[values.get('SW_UnitsLinear')] || null,
        details: [
            ...detail('Title', 'SW-Title'),
            ...detail('Author', 'SW-Author'),
            ...when('Created', 'SW-Created Date'),
            ...when('Last saved', 'SW-Last Saved Date'),
            ...detail('Last saved by', 'SW-Last Saved By'),
            ...detail('Configuration', 'SW-Configuration Name'),
            ...detail('Comments', 'SW-Comments'),
            ...detail('Keywords', 'SW-Keywords'),
            ...custom,
        ],
    };
}

// The picture SolidWorks saved with the file, as a PNG, or null.
export async function previewBytes(sections) {
    try {
        const png = await section(sections, 'PreviewPNG');
        return png && png[0] === 0x89 && png[1] === 0x50 ? png : null;
    } catch {
        return null;
    }
}

export async function readPreviewImage(buffer) {
    const sections = listSections(new Uint8Array(buffer));
    const png = await section(sections, 'PreviewPNG');
    return png && png[0] === 0x89 && png[1] === 0x50 ? new Blob([png], { type: 'image/png' }) : null;
}

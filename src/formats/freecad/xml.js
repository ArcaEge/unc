// FreeCAD's machine-written XML, and the properties in it.

// Document.xml and GuiDocument.xml are machine-written, so a small tag reader
// is enough: elements and their attributes, no text content (FreeCAD keeps
// every value in an attribute).
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeEntities(text) {
    return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, name) => {
        if (name[0] === '#') {
            const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : all;
        }
        return ENTITIES[name] ?? all;
    });
}

export function parseXml(text) {
    const root = { name: '#document', attrs: {}, children: [] };
    const stack = [root];
    const tags = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
    for (const match of text.matchAll(tags)) {
        if (match[1]) {
            for (let k = stack.length - 1; k > 0; k--) {
                if (stack[k].name === match[1]) { stack.length = k; break; }
            }
        } else if (match[2]) {
            const attrs = {};
            for (const [, key, double, single] of match[3].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
                attrs[key] = decodeEntities(double ?? single);
            }
            const node = { name: match[2], attrs, children: [] };
            stack[stack.length - 1].children.push(node);
            if (!match[4]) stack.push(node);
        }
    }
    return root;
}

export const childrenOf = (node, name) => (node ? node.children.filter((child) => child.name === name) : []);
export const childOf = (node, name) => (node ? node.children.find((child) => child.name === name) || null : null);
export function descend(node, ...names) {
    for (const name of names) node = childOf(node, name);
    return node;
}

// An object's properties by name, from <Properties> (and its extensions').
export function propertiesOf(node) {
    const out = new Map();
    for (const property of childrenOf(childOf(node, 'Properties'), 'Property')) out.set(property.attrs.name, property);
    return out;
}

export const valueOf = (property, tag) => childOf(property, tag)?.attrs.value;
export const text = (property) => valueOf(property, 'String') ?? '';
export const flag = (property) => valueOf(property, 'Bool') === 'true';
export const number = (property) => Number(valueOf(property, 'Float') ?? valueOf(property, 'Integer') ?? NaN);
export const link = (property) => valueOf(property, 'Link') || valueOf(property, 'LinkSub') || valueOf(property, 'XLink') || '';
export function links(property) {
    const list = childOf(property, 'LinkList');
    return list ? childrenOf(list, 'Link').map((item) => item.attrs.value).filter(Boolean) : [];
}
// A link to some of another object's faces, edges or vertices: the object and
// the names of the parts, from a LinkSub or a LinkSubList.
export function linkSubs(property) {
    const single = childOf(property, 'LinkSub');
    if (single) return single.attrs.value ? [{ object: single.attrs.value, subs: childrenOf(single, 'Sub').map((s) => s.attrs.value).filter(Boolean) }] : [];
    const list = childOf(property, 'LinkSubList');
    if (!list) return [];
    const out = [];
    for (const item of childrenOf(list, 'Link')) {
        const object = item.attrs.obj;
        if (!object) continue;
        let entry = out.find((e) => e.object === object);
        if (!entry) out.push(entry = { object, subs: [] });
        if (item.attrs.sub) entry.subs.push(item.attrs.sub);
    }
    return out;
}
// An enumeration's chosen name, when the file lists the names (a custom
// enumeration); otherwise its index, for the caller to name.
export function enumeration(property) {
    const integer = childOf(property, 'Integer');
    if (!integer) return { index: NaN, name: null };
    const index = Number(integer.attrs.value);
    const names = childrenOf(childOf(integer, 'CustomEnumList'), 'Enum').map((e) => e.attrs.value);
    return { index, name: names[index] ?? null };
}

// A placement as a 3x4 matrix (rotation rows, then translation), from its
// position and quaternion.
export function placementMatrix(property) {
    const p = childOf(property, 'PropertyPlacement');
    if (!p) return null;
    const [x, y, z, w] = ['Q0', 'Q1', 'Q2', 'Q3'].map((k) => Number(p.attrs[k]) || 0);
    const [px, py, pz] = ['Px', 'Py', 'Pz'].map((k) => Number(p.attrs[k]) || 0);
    return [
        1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), px,
        2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), py,
        2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), pz,
    ];
}

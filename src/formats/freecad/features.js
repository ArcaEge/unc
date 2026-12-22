// The feature tree: what each feature is called, and its settings.

import { childOf, childrenOf, enumeration, flag, link, linkSubs, links, number, text } from './xml.js';

// What each FreeCAD feature is called in its dialog, which of the viewer's
// icons it takes, and which of its properties are worth showing.
export const FEATURES = {
    'PartDesign::Pad': { title: 'Pad', kind: 'extrude', read: extrude('Pad') },
    'PartDesign::Pocket': { title: 'Pocket', kind: 'extrude', read: extrude('Pocket') },
    'PartDesign::Revolution': { title: 'Revolution', kind: 'revolve', read: revolve },
    'PartDesign::Groove': { title: 'Groove', kind: 'revolve', read: revolve },
    'PartDesign::Hole': { title: 'Hole', kind: 'hole', read: hole },
    'PartDesign::Fillet': { title: 'Fillet', kind: 'fillet', read: fillet },
    'PartDesign::Chamfer': { title: 'Chamfer', kind: 'chamfer', read: chamfer },
    'PartDesign::Draft': { title: 'Draft', kind: 'other', read: (p, s) => s.length('Angle', p, true) },
    'PartDesign::Thickness': { title: 'Thickness', kind: 'shell', read: thickness },
    'PartDesign::Mirrored': { title: 'Mirrored', kind: 'mirror', read: (p, s) => s.link('Mirror Plane', p.get('MirrorPlane')) },
    'PartDesign::LinearPattern': { title: 'Linear Pattern', kind: 'pattern', read: pattern('Length') },
    'PartDesign::PolarPattern': { title: 'Polar Pattern', kind: 'pattern', read: pattern('Angle') },
    'PartDesign::MultiTransform': { title: 'Multi Transform', kind: 'pattern', read: (p, s) => s.setting('Transformations', String(links(p.get('Transformations')).length)) },
    'PartDesign::Scaled': { title: 'Scaled', kind: 'pattern', read: generic },
    'PartDesign::Boolean': { title: 'Boolean', kind: 'combine', read: (p, s) => s.choice('Operation', p.get('Type'), ['Fuse', 'Cut', 'Common']) },
    'Part::Cut': { title: 'Cut', kind: 'combine', read: boolean },
    'Part::Fuse': { title: 'Union', kind: 'combine', read: boolean },
    'Part::MultiFuse': { title: 'Union', kind: 'combine', read: boolean },
    'Part::Common': { title: 'Intersection', kind: 'combine', read: boolean },
    'Part::MultiCommon': { title: 'Intersection', kind: 'combine', read: boolean },
    'Part::Extrusion': { title: 'Extrude', kind: 'extrude', read: generic },
    'Part::Revolution': { title: 'Revolve', kind: 'revolve', read: generic },
    'Part::Fillet': { title: 'Fillet', kind: 'fillet', read: partEdges },
    'Part::Chamfer': { title: 'Chamfer', kind: 'chamfer', read: partEdges },
    'Part::Mirroring': { title: 'Mirror', kind: 'mirror', read: generic },
    'Part::Thickness': { title: 'Thickness', kind: 'shell', read: generic },
};
export const TITLE_OF = (type) => (FEATURES[type]?.title || type.split('::').pop().replace(/Python$/, '').replace(/([a-z])([A-Z])/g, '$1 $2'));
export function kindOfType(type) {
    if (FEATURES[type]) return FEATURES[type].kind;
    if (/Sketch/.test(type)) return 'sketch';
    if (/Additive|Subtractive/.test(type)) return /Subtractive/.test(type) ? 'extrude' : 'extrude';
    return 'other';
}

// Collects a feature's dialog: settings (words) and parameters (numbers),
// with any expression a number is bound to.
export class Sheet {
    constructor(expressions, labels) {
        this.expressions = expressions;
        this.labels = labels;
        this.settings = [];
        this.parameters = [];
    }
    setting(label, value) { if (value !== null && value !== undefined && value !== '') this.settings.push([label, value]); return this; }
    yes(label, property) { if (property) this.setting(label, flag(property) ? 'Yes' : 'No'); return this; }
    choice(label, property, names) {
        if (!property) return null;
        const { index, name } = enumeration(property);
        const chosen = name ?? names[index] ?? (Number.isFinite(index) ? `Option ${index + 1}` : null);
        this.setting(label, chosen);
        return chosen;
    }
    link(label, property) {
        if (!property) return this;
        const found = linkSubs(property);
        if (!found.length && link(property)) found.push({ object: link(property), subs: [] });
        const targets = found.map(({ object, subs }) => [this.labels.get(object) || object, ...subs].join(' '));
        return this.setting(label, targets.join(', ') || 'None');
    }
    parameter(role, path, value, unit) {
        if (!Number.isFinite(value)) return this;
        this.parameters.push({ role, name: this.expressions.get(path) ? `= ${this.expressions.get(path)}` : '', expression: quantity(value, unit) });
        return this;
    }
    length(name, properties, skipZero = false, role = name) {
        const value = number(properties.get(name));
        if (!(skipZero && !value)) this.parameter(role, name, value, 'mm');
        return this;
    }
    angle(name, properties, skipZero = false, role = name) {
        const value = number(properties.get(name));
        if (!(skipZero && !value)) this.parameter(role, name, value, 'deg');
        return this;
    }
    count(name, properties, role = name) { return this.parameter(role, name, number(properties.get(name)), ''); }
}

function quantity(value, unit) {
    // At most six decimals and six significant figures past the point, as
    // FreeCAD would show them rather than as stored; float noise is 0.
    const fixed = Number(value.toFixed(6));
    const rounded = Math.abs(fixed) >= 1 ? Number(fixed.toFixed(Math.max(0, 6 - String(Math.trunc(Math.abs(fixed))).length))) : fixed;
    if (unit === 'deg') return `${rounded} deg`;
    return unit ? `${rounded} ${unit}` : String(rounded);
}

// Pad and Pocket: how far, which way, from which profile.
function extrude(what) {
    const types = what === 'Pad'
        ? ['Dimension', 'To last', 'To first', 'Up to face', 'Two dimensions', 'Up to shape']
        : ['Dimension', 'Through all', 'To first', 'Up to face', 'Two dimensions', 'Up to shape'];
    return (p, s) => {
        s.link('Profile', p.get('Profile'));
        const type = s.choice('Type', p.get('Type'), types);
        const sides = p.get('SideType') ? s.choice('Side', p.get('SideType'), ['One side', 'Two sides', 'Symmetric to plane']) : null;
        if (!sides && p.get('Midplane') && flag(p.get('Midplane'))) s.setting('Side', 'Symmetric to plane');
        s.yes('Reversed', p.get('Reversed'));
        if (type === 'Dimension' || type === 'Two dimensions') s.length('Length', p);
        if (type === 'Two dimensions' || sides === 'Two sides') {
            const second = p.get('Type2') ? s.choice('Type (side 2)', p.get('Type2'), types) : 'Dimension';
            if (second === 'Dimension') s.length('Length2', p, false, 'Length (side 2)');
        }
        if (/face|shape|first|last/i.test(type || '')) s.length('Offset', p, true);
        s.angle('TaperAngle', p, true, 'Taper Angle');
        s.angle('TaperAngle2', p, true, 'Taper Angle (side 2)');
        s.link('Up to face', /face/i.test(type || '') ? p.get('UpToFace') : null);
    };
}

function revolve(p, s) {
    s.link('Profile', p.get('Profile'));
    s.link('Axis', p.get('ReferenceAxis'));
    const type = s.choice('Type', p.get('Type'), ['Dimension', 'Through all', 'To first', 'Up to face', 'Two dimensions']);
    s.yes('Symmetric to plane', p.get('Midplane'));
    s.yes('Reversed', p.get('Reversed'));
    if (!type || /dimension/i.test(type)) s.angle('Angle', p);
    if (/two/i.test(type || '')) s.angle('Angle2', p, false, 'Angle (side 2)');
}

function hole(p, s) {
    s.yes('Threaded', p.get('Threaded'));
    s.length('Diameter', p);
    const depth = s.choice('Depth Type', p.get('DepthType'), ['Dimension', 'Through all']);
    if (depth !== 'Through all') s.length('Depth', p);
    const point = s.choice('Drill Point', p.get('DrillPoint'), ['Flat', 'Angled']);
    if (point === 'Angled') s.angle('DrillPointAngle', p, false, 'Tip Angle');
}

function edgeCount(p, s) {
    const base = linkSubs(p.get('Base'));
    const edges = base.reduce((total, b) => total + b.subs.length, 0);
    if (p.get('UseAllEdges') && flag(p.get('UseAllEdges'))) s.setting('Edges', 'All');
    else if (edges) s.setting('Edges', String(edges));
}

function fillet(p, s) {
    edgeCount(p, s);
    s.length('Radius', p);
}

function chamfer(p, s) {
    edgeCount(p, s);
    const type = s.choice('Chamfer Type', p.get('ChamferType'), ['Equal distance', 'Two distances', 'Distance and angle']);
    s.length('Size', p);
    if (type === 'Two distances') s.length('Size2', p, false, 'Size 2');
    if (type === 'Distance and angle') s.angle('Angle', p);
    s.yes('Flip Direction', p.get('FlipDirection'));
}

function thickness(p, s) {
    s.choice('Mode', p.get('Mode'), ['Skin', 'Pipe', 'Recto Verso']);
    s.choice('Join Type', p.get('Join'), ['Arc', 'Intersection']);
    s.yes('Make thickness inwards', p.get('Reversed'));
    s.length('Value', p, false, 'Thickness');
}

function pattern(measure) {
    return (p, s) => {
        s.link(measure === 'Length' ? 'Direction' : 'Axis', p.get(measure === 'Length' ? 'Direction' : 'Axis'));
        s.yes('Reversed', p.get('Reversed'));
        if (measure === 'Length') s.length('Length', p);
        else s.angle('Angle', p);
        s.count('Occurrences', p);
    };
}

function boolean(p, s) {
    s.link('Base', p.get('Base'));
    s.link('Tool', p.get('Tool'));
    if (p.get('Shapes')) s.setting('Shapes', links(p.get('Shapes')).map((name) => s.labels.get(name) || name).join(', '));
}

// Part workbench fillets and chamfers keep a size per edge.
function partEdges(p, s) {
    const list = childOf(p.get('Edges'), 'FilletEdges');
    const edges = childrenOf(list, 'FilletEdge');
    s.setting('Edges', String(edges.length));
    const sizes = [...new Set(edges.flatMap((e) => [Number(e.attrs.radius1), Number(e.attrs.radius2)]).filter(Number.isFinite))];
    sizes.slice(0, 4).forEach((size, k) => s.parameter(sizes.length > 1 ? `Size ${k + 1}` : 'Size', '', size, 'mm'));
}

// Anything else: its numbers, leaving out FreeCAD's own housekeeping.
const NUMERIC = /PropertyLength|PropertyDistance|PropertyAngle|PropertyFloat|PropertyInteger|PropertyQuantity|PropertyPercent/;
const HOUSEKEEPING = /^(_|Fuzzy|ArcFitTolerance|MapPathParameter|AttacherEngine|Refine|Placement|Visibility|ExpressionEngine)/;
export function generic(p, s) {
    for (const [name, property] of p) {
        if (HOUSEKEEPING.test(name) || !NUMERIC.test(property.attrs.type || '') || /Enumeration/.test(property.attrs.type)) continue;
        const value = number(property);
        if (!Number.isFinite(value) || !value) continue;
        const unit = /Angle/.test(property.attrs.type) ? 'deg' : /Length|Distance/.test(property.attrs.type) ? 'mm' : '';
        s.parameter(name, name, value, unit);
        if (s.parameters.length >= 12) break;
    }
}

// Draft's ShapeString: text drawn as outlines.
export function shapeString(p, s) {
    s.setting('Text', text(p.get('String')));
    s.setting('Font', text(p.get('FontFile')).split(/[\\/]/).pop());
    s.length('Size', p);
    s.length('Tracking', p, true);
}

// Sketcher's dimensional constraints, by type number.
const DIMENSIONS = { 6: 'Distance', 7: 'Horizontal Distance', 8: 'Vertical Distance', 9: 'Angle', 11: 'Radius', 18: 'Diameter' };
export function sketchDimensions(p, s) {
    const list = childOf(p.get('Constraints'), 'ConstraintList');
    childrenOf(list, 'Constrain').forEach((constraint, k) => {
        const role = DIMENSIONS[constraint.attrs.Type];
        if (!role) return;
        const name = constraint.attrs.Name || `Constraint${k + 1}`;
        const bound = s.expressions.get(`.Constraints.${constraint.attrs.Name}`) || s.expressions.get(`Constraints[${k}]`);
        const value = Number(constraint.attrs.Value);
        const driving = constraint.attrs.IsDriving !== '0';
        s.parameters.push({
            role: driving ? role : `${role} (reference)`,
            name: bound ? `${name} = ${bound}` : name,
            expression: role === 'Angle' ? quantity((value * 180) / Math.PI, 'deg') : quantity(value, 'mm'),
        });
    });
}

export function expressionsOf(properties) {
    const out = new Map();
    const engine = childOf(properties.get('ExpressionEngine'), 'ExpressionEngine');
    for (const expression of childrenOf(engine, 'Expression')) {
        if (expression.attrs.path) out.set(expression.attrs.path.replace(/^\./, ''), expression.attrs.expression);
        if (expression.attrs.path?.startsWith('.Constraints')) out.set(expression.attrs.path, expression.attrs.expression);
    }
    return out;
}

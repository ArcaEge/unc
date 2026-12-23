// The last touches every design gets, whichever format read it, so that a
// page can treat them all alike.

import { createMechanism } from '../assembly/mechanism.js';
import { properties } from '../measure/mass.js';
import { describeSteps, designUnit } from './steps.js';

export function finish(design) {
    describeSteps(design.timeline);
    design.unit = designUnit(design.timeline, design.unit);
    if (design.loadTimeline) {
        const load = design.loadTimeline;
        design.loadTimeline = async (...args) => {
            const answer = await load(...args);
            describeSteps(Array.isArray(answer) ? answer : answer.steps);
            return answer;
        };
    }
    design.kind = 'design';
    design.mechanism = (options) => createMechanism(design, options);
    // Its writers are only fetched when something is exported.
    design.export = async (...args) => (await import('../export/index.js')).exportBodies(design, ...args);
    design.properties = (bodies, mass) => properties(design, bodies, mass);
    return design;
}

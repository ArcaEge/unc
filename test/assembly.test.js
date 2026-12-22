// Joints, dragging and measuring.

import assert from 'node:assert/strict';
import test from 'node:test';
import { createMechanism } from '../src/assembly/mechanism.js';
import { measure, ready } from '../src/index.js';

await ready();
const near = (a, b, within = 1e-6) => assert.ok(Math.abs(a - b) < within, `${a} should be ${b}`);
const block = (x) => ({ bodies: [{ triangles: Float32Array.of(x, 0, 0, x + 1, 0, 0, x, 1, 1) }], sketches: [] });
const still = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const joint = (type, a, b, origin = [0, 0, 0], z = [1, 0, 0]) => ({ type, a, b, origin, z, x: [0, 1, 0], name: `${type} 1` });

test('parts fastened together move as one, along their joint only', () => {
    // 1 is held still; 2 slides along x on it; 3 is fastened to 2.
    const mechanism = createMechanism({ components: [block(0), block(1), block(2), block(3)], grounded: [1], joints: [joint('slider', 1, 2), joint('fastened', 2, 3)] });
    const slider = mechanism.clusterOf(3);
    assert.deepEqual(slider.components, [2, 3]);
    assert.equal(mechanism.clusterOf(1).locked, true);
    assert.equal(mechanism.clusterOf(0), null);
    assert.deepEqual(mechanism.motion(slider).move, [0, 0, 1]);
    const poses = mechanism.drag(mechanism.clusters.map(still), slider.index, { local: [2, 0, 0], point: [4, 1, 0], turn: null });
    const [x, y, z] = poses[slider.index].slice(12, 15);
    near(x, 2, 1e-2);
    near(y, 0, 1e-2);
    near(z, 0, 1e-2);
});

test('a design with no joints has no mechanism', () => {
    assert.equal(createMechanism({ components: [block(0)], joints: [] }), null);
});

test('curves are recognised from their pieces', () => {
    const ring = Array.from({ length: 33 }, (_, k) => [3 * Math.cos((k / 32) * 2 * Math.PI), 3 * Math.sin((k / 32) * 2 * Math.PI), 0]);
    const pieces = (points) => points.slice(1).map((point, k) => [points[k], point]);
    const circle = measure.describeCurve(pieces(ring));
    assert.equal(circle.type, 'Circle');
    near(circle.radius, 3);
    const arc = measure.describeCurve(pieces(ring.slice(0, 9)));
    assert.equal(arc.type, 'Arc');
    near(arc.angle, Math.PI / 2);
    const line = measure.describeCurve(pieces([[0, 0, 0], [1, 0, 0], [5, 0, 0]]));
    assert.deepEqual([line.type, line.length], ['Line', 5]);
});

test('two flat faces give their distance and how far apart their planes are', () => {
    const face = (z, x = 0) => {
        const triangles = [[[x, 0, z], [x + 1, 0, z], [x + 1, 1, z]]];
        return { ...measure.describeFace(triangles), triangles, segments: triangles.flatMap(([a, b, c]) => [[a, b], [b, c], [c, a]]) };
    };
    const found = measure.between(face(0), face(2, 3));
    near(found.planeToPlane, 2);
    near(found.gap, Math.hypot(2, 2));
    near(found.angle, 0);
});

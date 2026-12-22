// Reading glTF through three.js's own loader.

import { meshDesign } from '../../core/bodies.js';

// A glTF binary (.glb, from Blender or a game engine), read by
// three.js's own loader and flattened into triangles: metres, Y up.
const GLTF_TRIANGLES = 1e7;
export async function readGlb(buffer) {
    const [THREE, { GLTFLoader }] = await Promise.all([import('three'), import('three/addons/loaders/GLTFLoader.js')]);
    const gltf = await new Promise((resolve, reject) => new GLTFLoader().parse(buffer, '', resolve,
        (error) => reject(new Error(/version|magic|JSON|Unexpected/i.test(String(error?.message)) ? "it isn't a glTF file this preview can read" : 'it uses glTF data this preview can\'t read'))));
    if (!gltf.scene) throw new Error('it has no faces');
    gltf.scene.updateMatrixWorld(true);
    const meshes = [];
    let triangles = 0;
    const point = new THREE.Vector3();
    const colour = new THREE.Color();
    gltf.scene.traverse((object) => {
        // Triangles only: points and lines aren't a part's surface.
        if (!object.isMesh || object.isPoints || object.isLine || !object.geometry?.attributes?.position) return;
        const geometry = object.geometry;
        const index = geometry.index;
        const corners = index ? index.count : geometry.attributes.position.count;
        const count = corners - (corners % 3);
        // A mesh drawn several times (Blender's GPU instances) is each copy.
        const copies = object.isInstancedMesh ? object.count : 1;
        triangles += (count / 3) * copies;
        if (triangles > GLTF_TRIANGLES) throw new Error('it is too large to preview here');
        // Each corner as posed (bones, morph targets), then placed.
        const local = new Float32Array(count * 3);
        for (let k = 0; k < count; k++) {
            object.getVertexPosition(index ? index.getX(k) : k, point);
            local.set([point.x, point.y, point.z], k * 3);
        }
        const positions = new Float32Array(count * 3 * copies);
        const place = new THREE.Matrix4();
        for (let i = 0; i < copies; i++) {
            if (object.isInstancedMesh) object.getMatrixAt(i, place).premultiply(object.matrixWorld);
            else place.copy(object.matrixWorld);
            for (let k = 0; k < count; k++) {
                point.fromArray(local, k * 3).applyMatrix4(place);
                const at = (i * count + k) * 3;
                positions[at] = point.x * 100; positions[at + 1] = point.y * 100; positions[at + 2] = point.z * 100;
            }
        }
        // The material's base colour, as the screen shows it, for every
        // triangle (a mesh's groups can each have their own).
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        const colours = new Float32Array(count * copies);
        const shade = (material) => {
            const c = material?.color ? colour.copy(material.color).convertLinearToSRGB() : colour.setRGB(0.63, 0.63, 0.63);
            return [c.r, c.g, c.b];
        };
        const groups = geometry.groups?.length ? geometry.groups : [{ start: 0, count, materialIndex: 0 }];
        for (const group of groups) {
            const rgb = shade(materials[group.materialIndex] || materials[0]);
            for (let i = 0; i < copies; i++) {
                for (let t = Math.floor(group.start / 3); t < Math.min(count, group.start + group.count) / 3; t++) colours.set(rgb, (i * count / 3 + t) * 3);
            }
        }
        // Colours painted on the corners (COLOR_0), averaged per triangle,
        // over the material's own colour.
        const painted = geometry.attributes.color;
        if (painted) {
            for (let t = 0; t < count / 3; t++) {
                colour.setRGB(0, 0, 0);
                let r = 0; let g = 0; let b = 0;
                for (let c = 0; c < 3; c++) {
                    const v = index ? index.getX(t * 3 + c) : t * 3 + c;
                    r += painted.getX(v) / 3; g += painted.getY(v) / 3; b += painted.getZ(v) / 3;
                }
                colour.setRGB(r, g, b).convertLinearToSRGB();
                for (let i = 0; i < copies; i++) colours.set([colour.r, colour.g, colour.b], (i * count / 3 + t) * 3);
            }
        }
        meshes.push({ name: object.name, positions, colours });
    });
    return meshDesign(meshes, 'y');
}

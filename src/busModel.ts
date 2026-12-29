import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { meshGeometry, importedMaterials } from './vehicleModel';

export interface BusModelGeometries {
  glass: THREE.BufferGeometry;
  frontDoorGlass: THREE.BufferGeometry;
  rearDoorGlass: THREE.BufferGeometry;
  materials: THREE.Material[];
  body: THREE.BufferGeometry;
  frontDoorLeaf: THREE.BufferGeometry;
  rearDoorLeaf: THREE.BufferGeometry;
}

export async function loadBusModel(): Promise<BusModelGeometries | null> {
  if (typeof window === 'undefined') return null;
  try {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(import.meta.env.BASE_URL + 'models/blender/bus.glb');
    const body = meshGeometry(gltf.scene, 'BusBody', 'bus');
    const frontDoorLeaf = meshGeometry(gltf.scene, 'FrontDoorLeaf', 'bus');
    const rearDoorLeaf = meshGeometry(gltf.scene, 'RearDoorLeaf', 'bus');
    const glass = meshGeometry(gltf.scene, 'BusGlass', 'bus');
    const frontDoorGlass = meshGeometry(gltf.scene, 'FrontDoorGlass', 'bus');
    const rearDoorGlass = meshGeometry(gltf.scene, 'RearDoorGlass', 'bus');
    if (!glass || !frontDoorGlass || !rearDoorGlass || !body || !frontDoorLeaf || !rearDoorLeaf) {
      body?.dispose();
      frontDoorLeaf?.dispose();
      rearDoorLeaf?.dispose();
      glass?.dispose();
      frontDoorGlass?.dispose();
      rearDoorGlass?.dispose();
      return null;
    }
    return { glass, frontDoorGlass, rearDoorGlass, materials: importedMaterials(gltf.scene), body, frontDoorLeaf, rearDoorLeaf };
  } catch (error) {
    console.warn('Using procedural bus geometry', error);
    return null;
  }
}

// Shared by both fleets. Reuse the opaque instance buffer so even the sliding
// panes follow the same transform without a second per-frame matrix upload.
export function transitGlazing(group: THREE.Group, pairs: [THREE.InstancedMesh, THREE.BufferGeometry][]) {
  const material = new THREE.MeshPhysicalMaterial({
    color: 0x112030, roughness: .08, metalness: .22, clearcoat: 1,
    clearcoatRoughness: .05, envMapIntensity: 1.7, transparent: true,
    opacity: .75, depthWrite: false, side: THREE.DoubleSide,
  });
  material.forceSinglePass = true;
  const panes = pairs.map(([source, geometry]) => {
    const pane = new THREE.InstancedMesh(geometry, material, 0);
    pane.name = source.name + '-glass';
    pane.instanceMatrix = source.instanceMatrix;
    pane.frustumCulled = false;
    // An explicit map preserves the glass intensity when the scene dims.
    pane.onBeforeRender = (_, scene) => {
      if (material.envMap !== scene.environment) {
        material.envMap = scene.environment;
        material.needsUpdate = true;
      }
    };
    group.add(pane);
    return pane;
  });
  return () => panes.forEach((pane, i) => { pane.count = pairs[i][0].count; });
}

// Match the display vertices and tangent lamp bezels in vehicle_glb.py.
export function transitSign(y: number, z: number) {
  const plane = new THREE.PlaneGeometry(1.5, .26, 12);
  const p = plane.attributes.position;
  for (let i = 0; i < p.count; i++) p.setZ(i, .004 - .23 * p.getX(i) ** 2 - .25 * p.getY(i));
  return plane.translate(0, y, z);
}

export function transitLamp(x: number, y: number, z: number, angle: number) {
  return mergeGeometries([-1, 1].map(side => new THREE.CircleGeometry(.121, 20)
    .translate(0, 0, .02).rotateY(side * angle).translate(side * x, y, z)));
}

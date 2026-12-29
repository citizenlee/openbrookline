import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { meshGeometry, importedMaterials } from './vehicleModel';

export interface BusModelGeometries {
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
    if (!body || !frontDoorLeaf || !rearDoorLeaf) {
      body?.dispose();
      frontDoorLeaf?.dispose();
      rearDoorLeaf?.dispose();
      return null;
    }
    return { materials: importedMaterials(gltf.scene), body, frontDoorLeaf, rearDoorLeaf };
  } catch (error) {
    console.warn('Using procedural bus geometry', error);
    return null;
  }
}

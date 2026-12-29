import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { meshGeometry, importedMaterials } from './vehicleModel';

export interface TrolleyModelGeometries {
  materials: THREE.Material[];
  section: THREE.BufferGeometry;
  joint: THREE.BufferGeometry;
  doorLeaf: THREE.BufferGeometry;
}

export async function loadTrolleyModel(): Promise<TrolleyModelGeometries | null> {
  if (typeof window === 'undefined') return null;
  try {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(import.meta.env.BASE_URL + 'models/blender/trolley.glb');
    const section = meshGeometry(gltf.scene, 'Section', 'trolley');
    const joint = meshGeometry(gltf.scene, 'Joint', 'trolley');
    const doorLeaf = meshGeometry(gltf.scene, 'DoorLeaf', 'trolley');
    if (!section || !joint || !doorLeaf) {
      section?.dispose();
      joint?.dispose();
      doorLeaf?.dispose();
      return null;
    }
    return { materials: importedMaterials(gltf.scene), section, joint, doorLeaf };
  } catch (error) {
    console.warn('Using procedural trolley geometry', error);
    return null;
  }
}

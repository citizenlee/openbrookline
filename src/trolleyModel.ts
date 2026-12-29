import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export interface TrolleyModelGeometries {
  section: THREE.BufferGeometry;
  joint: THREE.BufferGeometry;
}

function normalizeGeometry(source: THREE.BufferGeometry, matrix: THREE.Matrix4): THREE.BufferGeometry {
  const geometry = source.clone();
  geometry.applyMatrix4(matrix);

  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const glow = geometry.getAttribute('_GLOW') ?? geometry.getAttribute('_glow');
  const color = geometry.getAttribute('color') ?? geometry.getAttribute('COLOR_0');
  if (!position) throw new Error('trolley geometry lacks POSITION');
  if (!normal) throw new Error('trolley geometry lacks NORMAL');
  if (!color) throw new Error('trolley geometry lacks COLOR_0');
  if (!glow) throw new Error('trolley geometry lacks _GLOW');
  if (position.itemSize !== 3 || normal.itemSize !== 3 || glow.itemSize !== 1 || color.itemSize < 3) {
    throw new Error('trolley geometry has malformed attribute sizes');
  }
  if (normal.count !== position.count || glow.count !== position.count || color.count !== position.count) {
    throw new Error('trolley geometry attribute counts do not match POSITION');
  }
  const index = geometry.getIndex();
  if (index) {
    for (let i = 0; i < index.count; i++) {
      const vertexIndex = index.getX(i);
      if (!Number.isInteger(vertexIndex) || vertexIndex < 0 || vertexIndex >= position.count) {
        throw new Error(`trolley geometry index ${vertexIndex} is outside ${position.count} vertices`);
      }
    }
  }

  const values = new Float32Array(glow.count);
  for (let i = 0; i < glow.count; i++) values[i] = glow.getX(i);
  geometry.setAttribute('aGlow', new THREE.Float32BufferAttribute(values, 1));
  geometry.deleteAttribute('_GLOW');
  geometry.deleteAttribute('_glow');

  if (color.itemSize === 4) {
    const rgb = new Float32Array(color.count * 3);
    for (let i = 0; i < color.count; i++) {
      rgb[i * 3] = color.getX(i);
      rgb[i * 3 + 1] = color.getY(i);
      rgb[i * 3 + 2] = color.getZ(i);
    }
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(rgb, 3));
  } else if (color !== geometry.getAttribute('color')) {
    geometry.setAttribute('color', color.clone());
  }
  geometry.deleteAttribute('COLOR_0');

  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function meshGeometry(scene: THREE.Object3D, name: string): THREE.BufferGeometry | null {
  let found: THREE.Mesh | null = null;
  scene.updateMatrixWorld(true);
  scene.traverse((node) => {
    if (!found && node instanceof THREE.Mesh && node.name === name) found = node;
  });
  if (!found) return null;
  const mesh = found as THREE.Mesh;
  return normalizeGeometry(mesh.geometry, mesh.matrixWorld);
}

export async function loadTrolleyModel(): Promise<TrolleyModelGeometries | null> {
  try {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(import.meta.env.BASE_URL + 'models/blender/trolley.glb');
    const section = meshGeometry(gltf.scene, 'Section');
    const joint = meshGeometry(gltf.scene, 'Joint');
    if (!section || !joint) {
      section?.dispose();
      joint?.dispose();
      return null;
    }
    return { section, joint };
  } catch (error) {
    console.warn('Using procedural trolley geometry', error);
    return null;
  }
}

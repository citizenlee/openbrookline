import * as THREE from 'three';

/** Normalize the shared vehicle GLB contract to the runtime attribute names. */
export function normalizeGeometry(source: THREE.BufferGeometry, matrix: THREE.Matrix4, label = 'vehicle'): THREE.BufferGeometry {
  const geometry = source.clone();
  geometry.applyMatrix4(matrix);

  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const glow = geometry.getAttribute('_GLOW') ?? geometry.getAttribute('_glow');
  const color = geometry.getAttribute('color') ?? geometry.getAttribute('COLOR_0');
  if (!position) throw new Error(`${label} geometry lacks POSITION`);
  if (!normal) throw new Error(`${label} geometry lacks NORMAL`);
  if (!color) throw new Error(`${label} geometry lacks COLOR_0`);
  if (!glow) throw new Error(`${label} geometry lacks _GLOW`);
  if (position.itemSize !== 3 || normal.itemSize !== 3 || glow.itemSize !== 1 || color.itemSize < 3) {
    throw new Error(`${label} geometry has malformed attribute sizes`);
  }
  if (normal.count !== position.count || glow.count !== position.count || color.count !== position.count) {
    throw new Error(`${label} geometry attribute counts do not match POSITION`);
  }
  for (let i = 0; i < position.count; i++) {
    const values = [position.getX(i), position.getY(i), position.getZ(i),
      normal.getX(i), normal.getY(i), normal.getZ(i), glow.getX(i),
      color.getX(i), color.getY(i), color.getZ(i)];
    if (!values.every(Number.isFinite)) throw new Error(`${label} geometry contains non-finite attributes`);
  }
  const index = geometry.getIndex();
  if (index) {
    for (let i = 0; i < index.count; i++) {
      const vertexIndex = index.getX(i);
      if (!Number.isInteger(vertexIndex) || vertexIndex < 0 || vertexIndex >= position.count) {
        throw new Error(`${label} geometry index ${vertexIndex} is outside ${position.count} vertices`);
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

/** Extract one named mesh from a glTF scene and normalize its transform. */
export function meshGeometry(scene: THREE.Object3D, name: string, label = 'vehicle'): THREE.BufferGeometry | null {
  let found: THREE.Mesh | null = null;
  scene.updateMatrixWorld(true);
  scene.traverse((node) => {
    if (!found && node instanceof THREE.Mesh && node.name === name) found = node;
  });
  if (!found) return null;
  const mesh = found as THREE.Mesh;
  return normalizeGeometry(mesh.geometry, mesh.matrixWorld, `${label} ${name}`);
}

export function importedMaterials(scene: THREE.Object3D): THREE.Material[] {
  const materials = new Set<THREE.Material>();
  scene.traverse(node => {
    if (node instanceof THREE.Mesh) {
      for (const material of [node.material].flat()) materials.add(material);
    }
  });
  return [...materials];
}

/** Keep the procedural meshes until a complete, valid GLB set is ready. */
export function swapModel(
  geometries: Record<string, THREE.BufferGeometry>,
  meshes: Record<string, THREE.InstancedMesh>,
  imported: THREE.Material[],
  usedMaterial: THREE.Material,
): void {
  for (const [name, geometry] of Object.entries(geometries)) {
    const mesh = meshes[name];
    if (!mesh) {
      geometry.dispose();
      continue;
    }
    const old = mesh.geometry;
    mesh.geometry = geometry;
    old.dispose();
  }
  for (const material of imported) if (material !== usedMaterial) material.dispose();
}

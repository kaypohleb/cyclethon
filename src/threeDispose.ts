import * as THREE from "three";

/** Release GPU resources held by a material (and its textures). */
function disposeMaterial(material: THREE.Material) {
  for (const key of Object.keys(material)) {
    const value = (material as unknown as Record<string, unknown>)[key];
    if (value instanceof THREE.Texture) value.dispose();
  }
  material.dispose();
}

/** Traverse and dispose mesh geometries/materials. */
export function disposeObject3D(root: THREE.Object3D) {
  root.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    mesh.geometry?.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (mat) disposeMaterial(mat);
    }
  });
}

/** Dispose all renderable resources in a scene (lights are cheap; meshes are not). */
export function disposeScene(scene: THREE.Scene) {
  for (let i = scene.children.length - 1; i >= 0; i--) {
    const child = scene.children[i]!;
    disposeObject3D(child);
    scene.remove(child);
  }
}

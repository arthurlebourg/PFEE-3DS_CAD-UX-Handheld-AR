import type * as THREE from 'three';

/**
 * Real-world size of the models whose dimensions are known: the length of
 * their largest dimension, in metres, keyed by GLB file name.
 *
 * glTF is meant to be in metres, but exports rarely are (the Rafale comes out
 * about 156 units long), so a known size is the only reliable scale. With it,
 * the ruler also reads its length at the model's real scale.
 */
export const MODEL_REAL_SIZES: Readonly<Record<string, number>> = {
    // Rafale M, 15.27 m long (French Ministry of the Armed Forces).
    'DassaultRafale.glb': 15.27,
};

/**
 * Metres per model unit, from the model's known real size and its largest
 * dimension in its own units; null when its real size is not known.
 */
export function metresPerUnit(modelName: string, localSize: THREE.Vector3): number | null {
    const realSize = MODEL_REAL_SIZES[modelName] as number | undefined;
    const largest = Math.max(localSize.x, localSize.y, localSize.z);
    return realSize !== undefined && largest > 0 ? realSize / largest : null;
}

/** The scale stored on a model at load (placed copies inherit it), or null. */
export function modelMetresPerUnit(model: THREE.Object3D): number | null {
    const scale: unknown = model.userData.metresPerUnit;
    return typeof scale === 'number' ? scale : null;
}

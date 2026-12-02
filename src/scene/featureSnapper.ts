import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

/** Snap radius around the crosshair, in CSS pixels. */
const SNAP_RADIUS_PX = 22;

/** A mesh's edges: both ends, and the normals of its two faces (opposite for an open border). */
interface Edges {
    ends: Float32Array;
    normals: Float32Array;
    count: number;
}

/**
 * FeatureSnapper: pulls the measuring aim onto the models' outline, within a
 * few pixels of the crosshair. An edge is on the outline when one of its
 * faces looks at the eye and the other away; the nose tip is where the outline
 * ends, so aiming at it or just past it lands on it.
 */
export class FeatureSnapper {
    private readonly cache = new WeakMap<THREE.BufferGeometry, Edges>();

    /** Works out the meshes' edges ahead of time, so the first aims don't stall. */
    public prepare(meshes: THREE.Mesh[]): void {
        for (const mesh of meshes) this.edges(mesh.geometry);
    }

    /**
     * The outline point closest to the aim ray, if within the snap radius.
     * `maxDistance` (the aimed surface) skips outlines hidden behind it.
     */
    public snap(meshes: THREE.Mesh[], ray: THREE.Ray, camera: THREE.Camera, maxDistance = Infinity): { point: THREE.Vector3; mesh: THREE.Mesh } | null {
        // Snap radius per unit of depth (elements[5] = 1 / tan(fov / 2)).
        const perDepth = (SNAP_RADIUS_PX * 2) / (camera.projectionMatrix.elements[5] * window.innerHeight);
        const a = new THREE.Vector3(), b = new THREE.Vector3(), n1 = new THREE.Vector3(), n2 = new THREE.Vector3();
        const onRay = new THREE.Vector3(), onEdge = new THREE.Vector3(), toEye = new THREE.Vector3();
        let best: { point: THREE.Vector3; mesh: THREE.Mesh } | null = null;
        let bestScore = 1;

        for (const mesh of meshes) {
            const local = ray.clone().applyMatrix4(mesh.matrixWorld.clone().invert());
            const scale = mesh.matrixWorld.getMaxScaleOnAxis();
            const { ends, normals, count } = this.edges(mesh.geometry);
            for (let e = 0; e < count; e++) {
                a.fromArray(ends, e * 6);
                toEye.subVectors(local.origin, a);
                if (n1.fromArray(normals, e * 6).dot(toEye) * n2.fromArray(normals, e * 6 + 3).dot(toEye) > 0) continue;
                b.fromArray(ends, e * 6 + 3);
                const offset = Math.sqrt(local.distanceSqToSegment(a, b, onRay, onEdge));
                const depth = onRay.distanceTo(local.origin);
                const score = offset / (perDepth * depth);
                if (score < bestScore && depth * scale < maxDistance * (1 + perDepth)) {
                    bestScore = score;
                    best = { point: onEdge.clone().applyMatrix4(mesh.matrixWorld), mesh };
                }
            }
        }
        return best;
    }

    private edges(geometry: THREE.BufferGeometry): Edges {
        const cached = this.cache.get(geometry);
        if (cached) return cached;

        // Weld by position: exports split vertices along hard edges.
        const shape = new THREE.BufferGeometry();
        shape.setAttribute('position', geometry.getAttribute('position'));
        if (geometry.index) shape.setIndex(geometry.index);
        const welded = mergeVertices(shape);
        const position = welded.getAttribute('position');
        const index = welded.index!;

        const ends: number[] = [], normals: number[] = [];
        const open = new Map<number, number[]>(); // edge key -> ends and normal of its first face
        const triangle = new THREE.Triangle(), normal = new THREE.Vector3();
        for (let t = 0; t < index.count; t += 3) {
            const v = [index.getX(t), index.getX(t + 1), index.getX(t + 2)];
            triangle.setFromAttributeAndIndices(position, v[0], v[1], v[2]).getNormal(normal);
            for (let k = 0; k < 3; k++) {
                const i = Math.min(v[k], v[(k + 1) % 3]), j = Math.max(v[k], v[(k + 1) % 3]);
                const key = i * position.count + j;
                const first = open.get(key);
                if (first) {
                    ends.push(...first.slice(0, 6));
                    normals.push(...first.slice(6), normal.x, normal.y, normal.z);
                    open.delete(key);
                } else {
                    open.set(key, [
                        position.getX(i), position.getY(i), position.getZ(i),
                        position.getX(j), position.getY(j), position.getZ(j),
                        normal.x, normal.y, normal.z,
                    ]);
                }
            }
        }
        // Open borders: always on the outline (opposite normals).
        for (const edge of open.values()) {
            ends.push(...edge.slice(0, 6));
            normals.push(...edge.slice(6), -edge[6], -edge[7], -edge[8]);
        }

        const edges = { ends: new Float32Array(ends), normals: new Float32Array(normals), count: ends.length / 6 };
        this.cache.set(geometry, edges);
        return edges;
    }
}

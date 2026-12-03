import * as THREE from 'three';

/**
 * WebXR only gives us "horizontal" or "vertical" — no semantic labels.
 * We colour horizontal planes by real-world Y height to show height levels:
 *   ≤ 0.15 m  → blue   (floor)
 *   0.15–1.0 m → orange (table / desk)
 *   > 1.0 m   → amber  (shelf / high surface)
 * Vertical planes (walls) are always green.
 */
const COLOR_FLOOR   = 0x2979ff; // blue
const COLOR_TABLE   = 0xff6d00; // orange
const COLOR_HIGH    = 0xffd740; // amber
const COLOR_WALL    = 0x00e676; // green
const COLOR_UNKNOWN = 0xb0bec5; // grey

const PLANE_OPACITY = 0.32;

/** Height thresholds in metres (reference-space Y, typically floor = 0). */
const TABLE_MIN_Y = 0.15;
const HIGH_MIN_Y  = 1.0;

interface TrackedPlane {
    mesh: THREE.Mesh;
    lastSeen: number; // XRFrame predictedDisplayTime
}

/**
 * PlaneDetector: wraps WebXR plane-detection.
 *
 * Each detected XRPlane is rendered as a coloured, semi-transparent polygon.
 * Horizontal planes are coloured by height so the floor and table surfaces
 * are visually distinct. The overlay is toggled via setVisible().
 */
export class PlaneDetector {
    public visible = false;
    public supported = false;

    private readonly scene: THREE.Scene;
    private planeGroup: THREE.Group;
    private tracked = new Map<XRPlane, TrackedPlane>();

    constructor(_scene: THREE.Scene, rig?: THREE.Object3D) {
        this.scene = _scene;
        this.planeGroup = new THREE.Group();
        this.planeGroup.visible = false;
        (rig ?? this.scene).add(this.planeGroup);
    }

    public onSessionStart(_session: XRSession): void {
        this.supported = true;
    }

    public onSessionEnd(): void {
        this.clear();
        this.supported = false;
    }

    public setVisible(show: boolean): void {
        this.visible = show;
        this.planeGroup.visible = show;
    }

    /** Call every frame inside animate(). */
    public update(frame: XRFrame, referenceSpace: XRReferenceSpace): void {
        const detectedPlanes: Set<XRPlane> = (frame as any).detectedPlanes;
        if (!detectedPlanes) return;

        const now = frame.predictedDisplayTime;

        detectedPlanes.forEach((plane) => {
            const pose = frame.getPose(plane.planeSpace, referenceSpace);
            if (!pose) return;

            if (this.tracked.has(plane)) {
                this.updatePlane(plane, pose, now);
            } else {
                this.addPlane(plane, pose, now);
            }
        });

        for (const [plane, tracked] of this.tracked) {
            if (tracked.lastSeen !== now) {
                this.planeGroup.remove(tracked.mesh);
                tracked.mesh.geometry.dispose();
                (tracked.mesh.material as THREE.Material).dispose();
                this.tracked.delete(plane);
            }
        }
    }

    public snapToPlane(point: THREE.Vector3, maxDist = 0.15): THREE.Vector3 {
        let bestPlane: { y: number; dist: number } | null = null;

        for (const [, tracked] of this.tracked) {
            const mesh = tracked.mesh;
            // Only horizontal planes — their local Y axis is the surface normal,
            // so their world-space Y position is the floor/table height.
            const planeY = mesh.position.y;
            const dist = Math.abs(point.y - planeY);
            if (dist > maxDist) continue;
            if (!bestPlane || dist < bestPlane.dist) {
                bestPlane = { y: planeY, dist };
            }
        }

        if (!bestPlane) return point.clone();
        return new THREE.Vector3(point.x, bestPlane.y, point.z);
    }

    public clear(): void {
        for (const tracked of this.tracked.values()) {
            this.planeGroup.remove(tracked.mesh);
            tracked.mesh.geometry.dispose();
            (tracked.mesh.material as THREE.Material).dispose();
        }
        this.tracked.clear();
    }

    // ── Private helpers ───────────────────────────────────────────────────────

    private addPlane(plane: XRPlane, pose: XRPose, now: number): void {
        const geo = this.buildGeometry(plane);
        const mat = new THREE.MeshBasicMaterial({
            color: this.colorFor(plane, pose),
            transparent: true,
            opacity: PLANE_OPACITY,
            side: THREE.DoubleSide,
            depthWrite: false,
        });
        const mesh = new THREE.Mesh(geo, mat);
        this.applyPose(mesh, pose);
        this.planeGroup.add(mesh);
        this.tracked.set(plane, { mesh, lastSeen: now });
    }

    private updatePlane(plane: XRPlane, pose: XRPose, now: number): void {
        const tracked = this.tracked.get(plane)!;
        tracked.lastSeen = now;

        if (plane.lastChangedTime >= tracked.mesh.geometry.userData.builtAt) {
            tracked.mesh.geometry.dispose();
            tracked.mesh.geometry = this.buildGeometry(plane);
        }

        // Update colour: height may have been refined since the plane was added.
        (tracked.mesh.material as THREE.MeshBasicMaterial).color.setHex(
            this.colorFor(plane, pose)
        );

        this.applyPose(tracked.mesh, pose);
    }

    private buildGeometry(plane: XRPlane): THREE.BufferGeometry {
        const pts = plane.polygon;
        const verts: number[] = [];
        const indices: number[] = [];

        for (const p of pts) {
            verts.push(p.x, p.y, p.z);
        }
        for (let i = 1; i < pts.length - 1; i++) {
            indices.push(0, i, i + 1);
        }

        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
        geo.setIndex(indices);
        geo.userData.builtAt = Date.now();
        return geo;
    }

    private applyPose(mesh: THREE.Mesh, pose: XRPose): void {
        mesh.matrix.fromArray(pose.transform.matrix);
        mesh.matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
        mesh.matrixAutoUpdate = false;
    }

    /**
     * Returns a colour based on plane orientation and real-world height.
     * Horizontal planes are blue (floor), orange (table) or amber (high)
     * depending on their Y position in reference space.
     * Vertical planes are always green.
     */
    private colorFor(plane: XRPlane, pose: XRPose): number {
        const orientation: string = (plane as any).orientation ?? 'unknown';

        if (orientation === 'vertical') return COLOR_WALL;

        if (orientation === 'horizontal') {
            // Y component of the pose translation in reference space.
            const y = pose.transform.position.y;
            if (y < TABLE_MIN_Y) return COLOR_FLOOR;
            if (y < HIGH_MIN_Y)  return COLOR_TABLE;
            return COLOR_HIGH;
        }

        return COLOR_UNKNOWN;
    }
}

import * as THREE from 'three';

type Axis = 'x' | 'y' | 'z';

const NORMALS: Record<Axis, THREE.Vector3> = {
    x: new THREE.Vector3(1, 0, 0),
    y: new THREE.Vector3(0, 1, 0),
    z: new THREE.Vector3(0, 0, 1),
};

/**
 * ClippingController: applies a single clipping plane to all meshes of a model.
 *
 * Usage:
 *   controller.setModel(model);        // call once after model loads
 *   controller.enable();               // show cut + apply clipping
 *   controller.setAxis('y');           // change cut direction
 *   controller.setProgress(0.5);       // move cut to 50% along axis
 *   controller.disable();              // remove clipping, hide visual
 */
export class ClippingController {
    private readonly plane = new THREE.Plane();
    private readonly capMesh: THREE.Mesh;

    private model: THREE.Object3D | null = null;
    private axis: Axis = 'y';
    private progress = 0.5; // 0 = min side, 1 = max side
    private active = false;

    private bbox = new THREE.Box3();

    constructor(scene: THREE.Scene) {
        // Semi-transparent cap disc that sits at the cut position
        const geo = new THREE.CircleGeometry(0.5, 64);
        const mat = new THREE.MeshBasicMaterial({
            color: 0x38bdf8,
            transparent: true,
            opacity: 0.18,
            side: THREE.DoubleSide,
            depthWrite: false,
        });
        this.capMesh = new THREE.Mesh(geo, mat);
        this.capMesh.visible = false;
        scene.add(this.capMesh);
    }

    public setModel(model: THREE.Object3D): void {
        this.model = model;
        this.bbox.setFromObject(model);
        this.applyClipping();
        this.updateCapMesh();
    }

    public enable(): void {
        this.active = true;
        this.applyClipping();
        this.capMesh.visible = true;
    }

    public disable(): void {
        this.active = false;
        this.applyClipping();
        this.capMesh.visible = false;
    }

    public get isActive(): boolean {
        return this.active;
    }

    public setAxis(axis: Axis): void {
        this.axis = axis;
        if (this.model) this.bbox.setFromObject(this.model);
        this.applyClipping();
        this.updateCapMesh();
    }

    public getAxis(): Axis {
        return this.axis;
    }

    /** progress: 0.0 → no cut (keep all), 1.0 → cut everything */
    public setProgress(progress: number): void {
        this.progress = Math.max(0, Math.min(1, progress));
        this.applyClipping();
        this.updateCapMesh();
    }

    public getProgress(): number {
        return this.progress;
    }

    // ── private ──────────────────────────────────────────────────────────────

    private computeConstant(): number {
        if (!this.model) return 0;
        const normal = NORMALS[this.axis];
        const min = normal.dot(this.bbox.min);
        const max = normal.dot(this.bbox.max);
        // plane equation: normal·x + constant = 0  →  clip where normal·x > -constant
        // We want to keep the side of the model from min to (min + progress*(max-min))
        const cutAt = min + this.progress * (max - min);
        return -cutAt;
    }

    private applyClipping(): void {
        if (!this.model) return;

        const planes = this.active ? [this.plane] : [];
        const normal = NORMALS[this.axis];
        const constant = this.computeConstant();
        this.plane.set(normal, constant);

        this.model.traverse((obj) => {
            if (!(obj instanceof THREE.Mesh)) return;
            const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (const mat of materials) {
                mat.clippingPlanes = planes;
                mat.needsUpdate = true;
            }
        });
    }

    private updateCapMesh(): void {
        if (!this.model) return;
        const normal = NORMALS[this.axis];
        const constant = this.computeConstant();
        const cutAt = -constant;

        // Position cap at cut position
        this.capMesh.position.copy(
            this.model.position.clone().add(
                normal.clone().multiplyScalar(cutAt - normal.dot(this.model.position))
            )
        );

        // Orient cap to face along the cut axis
        this.capMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);

        // Scale cap to fit model cross-section
        const size = new THREE.Vector3();
        this.bbox.getSize(size);
        const maxExtent = Math.max(size.x, size.y, size.z) * 0.6;
        this.capMesh.scale.setScalar(maxExtent);
    }
}

import * as THREE from 'three';

const CUT_COLOR = 0xe0402a;
/** The plane is drawn this much larger than the models it cuts. */
const PLANE_MARGIN = 1.3;
const UP = new THREE.Vector3(0, 1, 0);

/**
 * SectionPlane: a plane that cuts every model, the CAD way.
 *
 * Model materials get the plane as a clipping plane, so everything on the
 * near side of it disappears. Inside the parts, seen through the cut, back
 * faces are drawn plain red: the cut reads as solid matter without needing
 * closed meshes (exported models rarely are). A thin outline and a faint
 * veil show where the plane is.
 *
 * The plane is kept as a point and a normal; the kept side is the one the
 * normal points to (away from the camera when it appeared).
 */
export class SectionPlane {
    private readonly scene: THREE.Scene;
    private readonly plane = new THREE.Plane();
    private readonly origin = new THREE.Vector3();
    private readonly normal = new THREE.Vector3();
    private readonly inside: THREE.MeshBasicMaterial;
    /** Red back-face copies of the model meshes, and the materials cut, with their own side. */
    private readonly helpers: THREE.Mesh[] = [];
    private readonly clipped: { material: THREE.Material; side: THREE.Side }[] = [];
    private readonly visual = new THREE.Group();

    /** State a gesture is measured from. */
    private startOrigin = new THREE.Vector3();
    private startNormal = new THREE.Vector3();
    private size = 1;

    constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
        this.scene = scene;
        renderer.localClippingEnabled = true;

        this.inside = new THREE.MeshBasicMaterial({ color: CUT_COLOR, side: THREE.BackSide, clippingPlanes: [this.plane] });

        const veil = new THREE.Mesh(
            new THREE.PlaneGeometry(1, 1),
            new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false }),
        );
        const outline = new THREE.LineSegments(
            new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1)),
            new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 }),
        );
        this.visual.add(veil, outline);
    }

    /** Cuts `models` with a vertical plane through their centre, facing `camera`. */
    public start(models: THREE.Object3D[], camera: THREE.Camera): void {
        const box = new THREE.Box3();
        for (const model of models) box.expandByObject(model);
        if (box.isEmpty()) return;
        box.getCenter(this.origin);
        this.size = box.getSize(new THREE.Vector3()).length() * PLANE_MARGIN;

        // Facing the camera, kept upright: the camera's forward, levelled.
        camera.getWorldDirection(this.normal).setY(0);
        if (this.normal.lengthSq() < 1e-6) this.normal.set(0, 0, -1);
        this.normal.normalize();

        // Listed first: cutting adds helper meshes the traversal would visit too.
        const meshes: THREE.Mesh[] = [];
        for (const model of models) {
            model.traverse((child) => {
                if ((child as THREE.Mesh).isMesh) meshes.push(child as THREE.Mesh);
            });
        }
        for (const mesh of meshes) this.cut(mesh);
        this.scene.add(this.visual);
        this.update();
    }

    /** Removes the cut and everything added for it. */
    public stop(): void {
        for (const helper of this.helpers) helper.removeFromParent();
        for (const { material, side } of this.clipped) {
            material.clippingPlanes = null;
            material.side = side;
            material.needsUpdate = true;
        }
        this.helpers.length = 0;
        this.clipped.length = 0;
        this.scene.remove(this.visual);
    }

    /** Freezes the pose a gesture is measured from. */
    public beginGesture(): void {
        this.startOrigin.copy(this.origin);
        this.startNormal.copy(this.normal);
    }

    /** Pushes the plane along its normal by a share of the models' size. */
    public push(amount: number): void {
        this.origin.copy(this.startOrigin).addScaledVector(this.startNormal, amount * this.size);
        this.update();
    }

    /** Turns the plane around the vertical (twist) and around its own horizontal axis (tilt). */
    public turn(twist: number, tilt: number): void {
        const side = new THREE.Vector3().crossVectors(UP, this.startNormal);
        if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
        side.normalize();
        this.normal.copy(this.startNormal)
            .applyAxisAngle(side, tilt)
            .applyAxisAngle(UP, twist)
            .normalize();
        this.update();
    }

    private cut(mesh: THREE.Mesh): void {
        const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const material of materials) {
            // Front faces only, so the red inside isn't hidden by double-sided parts.
            this.clipped.push({ material, side: material.side });
            material.clippingPlanes = [this.plane];
            material.side = THREE.FrontSide;
            material.needsUpdate = true;
        }
        const helper = new THREE.Mesh(mesh.geometry, this.inside);
        mesh.add(helper);
        this.helpers.push(helper);
    }

    private update(): void {
        this.plane.setFromNormalAndCoplanarPoint(this.normal, this.origin);
        this.visual.position.copy(this.origin);
        this.visual.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), this.normal);
        this.visual.scale.setScalar(this.size);
    }
}

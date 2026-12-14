import * as THREE from 'three';
import { realToScene } from '../scene/sceneRotator.js';

/** Physical distance (metres) beyond which placement is blocked. */
export const MAX_PLACEMENT_DISTANCE = 5.0;

const COLOR_IN_RANGE  = 0x00e676; // green
const COLOR_OUT_RANGE = 0xff3d00; // red-orange
const COLOR_PENDING   = 0xffffff; // surface seen, still stabilizing

/** Duration of the pop played when the reticle locks onto a stable surface. */
const LOCK_POP_MS = 300;
/** Extra scale at the start of the lock pop. */
const LOCK_POP_SCALE = 0.3;
/** Pulse period of the pending reticle. */
const PENDING_PULSE_MS = 900;


export class PlacementOverlay {
    // ── Three.js reticle ─────────────────────────────────────────────────────
    private reticle: THREE.Group;
    private ringMat: THREE.MeshBasicMaterial;
    private dotMat: THREE.MeshBasicMaterial;
    private wasPending = false;
    private lockStart = -Infinity;

    // ── DOM elements ─────────────────────────────────────────────────────────
    private distanceWarningEl: HTMLDivElement;

    constructor(scene: THREE.Scene) {
        // Flat ring (outer indicator)
        this.ringMat = new THREE.MeshBasicMaterial({
            color: COLOR_IN_RANGE,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.85,
            depthWrite: false,
        });
        const ringGeo = new THREE.RingGeometry(0.06, 0.12, 36);
        ringGeo.rotateX(-Math.PI / 2);

        // Centre dot
        this.dotMat = new THREE.MeshBasicMaterial({
            color: COLOR_IN_RANGE,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.6,
            depthWrite: false,
        });
        const dotGeo = new THREE.CircleGeometry(0.02, 24);
        dotGeo.rotateX(-Math.PI / 2);

        this.reticle = new THREE.Group();
        this.reticle.add(new THREE.Mesh(ringGeo, this.ringMat));
        this.reticle.add(new THREE.Mesh(dotGeo, this.dotMat));
        this.reticle.visible = false;
        this.reticle.renderOrder = 1; // avoid z-fighting with the floor
        scene.add(this.reticle);

        // DOM distance warning
        this.distanceWarningEl = document.createElement('div');
        this.distanceWarningEl.className = 'ar-distance-warning';
        this.distanceWarningEl.textContent = 'Too far — move closer';
        this.distanceWarningEl.style.display = 'none';

        this.injectStyles();
    }

    /** Mounts DOM elements into the dom-overlay root. */
    public attach(parent: HTMLElement): void {
        parent.appendChild(this.distanceWarningEl);
        this.distanceWarningEl.addEventListener('beforexrselect', (e) => e.preventDefault());
    }

    /** Toggles all overlay elements (call on XR session start/end). */
    public setVisible(visible: boolean): void {
        if (!visible) {
            this.hideReticle();
        }
    }

    /**
     * Updates reticle position and colour each frame. The pose is real-world
     * (hit-test); the rig maps it into the rotated / rescaled scene.
     * @param devicePosition where the device is, real-world too: the range is
     *   measured from it, not from where the session started.
     * @param pending true while surface mapping is still stabilizing: the
     *   reticle pulses in white, and pops when it then locks onto the surface.
     * @returns true when the position is within MAX_PLACEMENT_DISTANCE of the device.
     */
    public updateReticle(
        posePosition: THREE.Vector3,
        poseRotation: THREE.Quaternion,
        devicePosition: THREE.Vector3,
        xrRig: THREE.Object3D,
        pending = false
    ): boolean {
        this.reticle.visible = true;
        realToScene(xrRig, posePosition, poseRotation, this.reticle.position, this.reticle.quaternion);

        const now = performance.now();
        if (this.wasPending && !pending) {
            this.lockStart = now;
        }
        this.wasPending = pending;

        const inRange = posePosition.distanceTo(devicePosition) <= MAX_PLACEMENT_DISTANCE;
        if (pending) {
            const pulse = 0.5 + 0.5 * Math.sin((now / PENDING_PULSE_MS) * Math.PI * 2);
            this.ringMat.color.setHex(COLOR_PENDING);
            this.dotMat.color.setHex(COLOR_PENDING);
            this.ringMat.opacity = 0.35 + 0.3 * pulse;
            this.dotMat.opacity = 0.3;
            this.reticle.scale.setScalar(0.9 + 0.05 * pulse);
            this.distanceWarningEl.style.display = 'none';
            return inRange;
        }

        const t = Math.min(1, (now - this.lockStart) / LOCK_POP_MS);
        this.reticle.scale.setScalar(1 + LOCK_POP_SCALE * (1 - t) * (1 - t));
        this.ringMat.opacity = 0.85;
        this.dotMat.opacity = 0.6;

        const color = inRange ? COLOR_IN_RANGE : COLOR_OUT_RANGE;
        this.ringMat.color.setHex(color);
        this.dotMat.color.setHex(color);
        this.distanceWarningEl.style.display = inRange ? 'none' : 'flex';
        return inRange;
    }

    /** Hides the reticle and distance warning when no hit-test result is available. */
    public hideReticle(): void {
        this.reticle.visible = false;
        this.wasPending = false;
        this.distanceWarningEl.style.display = 'none';
    }

    private injectStyles(): void {
        const id = 'ar-placement-overlay-styles';
        if (document.getElementById(id)) return;
        const style = document.createElement('style');
        style.id = id;
        style.textContent = `
            .ar-distance-warning {
                position: fixed;
                bottom: 110px;
                left: 50%;
                transform: translateX(-50%);
                display: flex;
                align-items: center;
                padding: 6px 16px;
                border-radius: 999px;
                background: rgba(200, 50, 0, 0.82);
                color: #fff;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                font-size: 12px;
                font-weight: 600;
                white-space: nowrap;
                backdrop-filter: blur(10px);
                -webkit-backdrop-filter: blur(10px);
                border: 1px solid rgba(255, 100, 50, 0.5);
                box-shadow: 0 4px 16px rgba(0,0,0,0.4);
                z-index: 1200;
                pointer-events: none;
                user-select: none;
            }
        `;
        document.head.appendChild(style);
    }
}
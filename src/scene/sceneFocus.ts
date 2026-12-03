import * as THREE from 'three';
import type { HistoryAction } from '../history/historyManager.js';
import type { SceneTransform } from './sceneRotator.js';

export interface SceneFocusDeps {
    /** The main camera: a child of the rig, so its local pose is the device's real-world pose. */
    camera: THREE.Object3D;
    /** The camera rig, holding the inverse scene transform and the rig scale. */
    rig: THREE.Object3D;
    /** The camera the screen shows, for its field of view. */
    viewCamera(): THREE.Camera;
    getSceneTransform(): SceneTransform;
    setSceneTransform(transform: SceneTransform): void;
    getPerceivedScale(): number;
    setPerceivedScale(scale: number): void;
    /** Pushes an undoable action to the history. */
    onAction(action: HistoryAction): void;
}

/** Length of a focus transition. */
const DURATION_MS = 450;
/** The focused point lands this far in front of the device (real metres), at most / at least. */
const MIN_DISTANCE = 0.25;
const MAX_DISTANCE = 1.2;
/** Share of the half field of view a framed object's bounding sphere fills. */
const FILL = 0.6;
/** Perceived-scale bounds, as the ViewController's. */
const MIN_PERCEIVED_SCALE = 0.1;
const MAX_PERCEIVED_SCALE = 10;

interface Transition {
    start: number;
    fromScale: number;
    toScale: number;
    from: SceneTransform;
    /** Real-world point, in front of the device, the target is brought to. */
    goal: THREE.Vector3;
    /** The target's current scene point; re-read every step, as a rescale moves it. */
    target: () => THREE.Vector3;
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const easeInOutCubic = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/**
 * SceneFocus: brings a scene point (or an object, framed) in front of the
 * device, for the minimap.
 *
 * In handheld AR the camera is the phone and cannot be moved: as the view
 * gestures do, the scene moves instead. The transition eases the scene
 * transform's offset (orientation untouched) and, to frame an object, the
 * perceived scale, through the same setters the ViewController uses, then
 * records one undoable step. A view gesture or an undo cancels it where it is.
 */
export class SceneFocus {
    private readonly deps: SceneFocusDeps;
    private transition: Transition | null = null;

    constructor(deps: SceneFocusDeps) {
        this.deps = deps;
    }

    public get isAnimating(): boolean {
        return this.transition !== null;
    }

    /** Brings a scene point in front of the device, at the scale it has. */
    public focusPoint(point: THREE.Vector3): void {
        const fixed = point.clone();
        this.start(() => fixed, null);
    }

    /** Brings an object in front of the device, rescaled so it fills the view. */
    public focusObject(object: THREE.Object3D): void {
        const box = new THREE.Box3();
        const center = new THREE.Vector3();
        const target = (): THREE.Vector3 => {
            object.updateWorldMatrix(true, true);
            box.setFromObject(object);
            return box.getCenter(center);
        };

        target();
        if (box.isEmpty()) return;
        // The meshes are not scaled by the rig: this radius holds at any scale.
        const radius = box.getBoundingSphere(new THREE.Sphere()).radius;
        this.start(target, radius);
    }

    /** Advances the transition; call once per frame. */
    public tick(now: number): void {
        const transition = this.transition;
        if (!transition) return;

        const progress = Math.min(1, (now - transition.start) / DURATION_MS);
        this.apply(transition, easeInOutCubic(progress));
        if (progress >= 1) this.finish();
    }

    /** Stops the transition where it is, recording what it already did. */
    public cancel(): void {
        this.finish();
    }

    private start(target: () => THREE.Vector3, radius: number | null): void {
        this.cancel();
        const { camera, rig } = this.deps;

        // Where the target appears now, in the real world (the rig maps real to scene).
        rig.updateMatrix();
        const apparent = target().clone().applyMatrix4(rig.matrix.clone().invert());
        const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
        const distance = clamp(apparent.distanceTo(camera.position), MIN_DISTANCE, MAX_DISTANCE);
        const goal = camera.position.clone().addScaledVector(forward, distance);

        const fromScale = this.deps.getPerceivedScale();
        let toScale = fromScale;
        if (radius !== null && radius > 0) {
            // The narrower of the two half fields of view.
            const projection = this.deps.viewCamera().projectionMatrix.elements;
            const tanHalf = Math.min(1 / projection[0], 1 / projection[5]);
            // A scene length L appears as L * perceived scale in the real world.
            toScale = clamp((distance * tanHalf * FILL) / radius, MIN_PERCEIVED_SCALE, MAX_PERCEIVED_SCALE);
        }

        this.transition = {
            start: performance.now(),
            fromScale,
            toScale,
            from: this.deps.getSceneTransform(),
            goal,
            target,
        };
    }

    /**
     * A scene point p appears at `orientation * p / rigScale + offset`: the
     * offset putting the target on the goal is solved after the rescale, so
     * the eased offset lands exactly at the end.
     */
    private apply(transition: Transition, eased: number): void {
        if (transition.toScale !== transition.fromScale) {
            this.deps.setPerceivedScale(
                transition.fromScale * Math.pow(transition.toScale / transition.fromScale, eased),
            );
        }

        const rigScale = this.deps.rig.scale.x;
        const goalOffset = transition.goal.clone().sub(
            transition.target().clone().applyQuaternion(transition.from.orientation).divideScalar(rigScale),
        );
        this.deps.setSceneTransform({
            orientation: transition.from.orientation.clone(),
            offset: transition.from.offset.clone().lerp(goalOffset, eased),
        });
    }

    private finish(): void {
        const transition = this.transition;
        if (!transition) return;
        this.transition = null;

        const startScale = transition.fromScale;
        const startTransform = transition.from;
        const endScale = this.deps.getPerceivedScale();
        const endTransform = this.deps.getSceneTransform();
        const moved = endTransform.offset.distanceTo(startTransform.offset) > 1e-4;
        if (!moved && Math.abs(endScale - startScale) < 1e-3) return;

        this.deps.onAction({
            description: 'Focus from minimap',
            undo: () => {
                this.deps.setPerceivedScale(startScale);
                this.deps.setSceneTransform(startTransform);
            },
            redo: () => {
                this.deps.setPerceivedScale(endScale);
                this.deps.setSceneTransform(endTransform);
            },
        });
    }
}

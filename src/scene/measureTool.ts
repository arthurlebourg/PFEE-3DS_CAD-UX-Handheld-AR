import * as THREE from 'three';
import type { HistoryAction } from '../history/historyManager.js';
import { Ruler } from './ruler.js';
import type { RulerPoints } from './ruler.js';
import { modelMetresPerUnit } from './modelSizes.js';

/**
 * How often the models are probed under the crosshair. Each probe is a GPU
 * pick, whose pixel readback stalls the pipeline, so it is not run every frame.
 */
const MODEL_PROBE_INTERVAL_MS = 100;

/** What the crosshair is on: a model piece wins over the real surface behind it. */
export type AimTarget = 'model' | 'surface' | null;

/** Which end the + button places next. */
export type NextEnd = 'first' | 'second' | 'new';

/** A point on a model piece, in scene space, and the placed model it belongs to. */
export interface ModelHit {
    point: THREE.Vector3;
    model: THREE.Object3D | null;
}

/** The ruler's ends, plus the model each one landed on (null on a real surface). */
export interface RulerState extends RulerPoints {
    startModel: THREE.Object3D | null;
    endModel: THREE.Object3D | null;
}

export interface MeasureToolDeps {
    /** The visible model piece under the screen centre, if any. */
    probeModel(): ModelHit | null;
    /** Scene point to real-world coordinates. */
    sceneToReal(point: THREE.Vector3): THREE.Vector3;
    /** The model a ruler with no end on a model is read against (the latest one of known size). */
    fallbackModel(): THREE.Object3D | null;
    /** Pushes an undoable action to the history. */
    onAction(action: HistoryAction): void;
}

/**
 * MeasureTool: aims the crosshair and places the ruler's ends.
 *
 * Main feeds it the real surface under the screen centre each frame; the
 * models are probed here, throttled. There is one ruler at a time: the first
 * end of a new ruler replaces the previous one. Each end placed is one
 * undoable step, which is also how a ruler is removed.
 *
 * Besides its length in the room, the ruler is read in a model's own frame
 * when that model's real size is known: the model one of its ends is on, or
 * failing that the latest placed one. That reading follows the model's
 * current display scale, as the ruler stays in the room.
 */
export class MeasureTool {
    private readonly deps: MeasureToolDeps;
    private readonly rig: THREE.Object3D;
    private readonly ruler: Ruler;

    private active = false;
    private surface: THREE.Vector3 | null = null;
    /** Real-world point of the latest model probe, and the model it hit. */
    private modelPoint: THREE.Vector3 | null = null;
    private aimModel: THREE.Object3D | null = null;
    private lastProbe = -Infinity;
    private startModel: THREE.Object3D | null = null;
    private endModel: THREE.Object3D | null = null;

    constructor(rig: THREE.Object3D, deps: MeasureToolDeps) {
        this.deps = deps;
        this.rig = rig;
        this.ruler = new Ruler(rig);
    }

    public attach(parent: HTMLElement): void {
        this.ruler.attach(parent);
    }

    /** Hides the ruler outside the AR session. */
    public setVisible(visible: boolean): void {
        this.ruler.setVisible(visible);
    }

    /** Turns the crosshair on (Measure state) or off; the ruler stays shown either way. */
    public setActive(active: boolean): void {
        this.active = active;
        this.modelPoint = null;
        this.aimModel = null;
        this.lastProbe = -Infinity;
    }

    /** The real-world surface point under the screen centre this frame, or null. */
    public setSurface(point: THREE.Vector3 | null): void {
        this.surface = point;
    }

    public get target(): AimTarget {
        if (!this.active) return null;
        if (this.modelPoint) return 'model';
        return this.surface ? 'surface' : null;
    }

    public get nextEnd(): NextEnd {
        const { start, end } = this.ruler.getPoints();
        if (!start) return 'first';
        return end ? 'new' : 'second';
    }

    /** Where the next end would land on screen, in CSS pixels; null when not aiming. */
    public aimOnScreen(camera: THREE.Camera): { x: number; y: number } | null {
        const aim = this.aimPoint();
        if (!aim) return null;
        this.rig.updateWorldMatrix(true, false);
        const ndc = this.rig.localToWorld(aim).project(camera);
        return { x: ((ndc.x + 1) / 2) * window.innerWidth, y: ((1 - ndc.y) / 2) * window.innerHeight };
    }

    /** Per frame: refreshes the aim and lays out the ruler. */
    public update(camera: THREE.Camera): void {
        if (this.active && performance.now() - this.lastProbe >= MODEL_PROBE_INTERVAL_MS) {
            this.probe();
        }
        this.ruler.setAim(this.aimPoint());
        this.ruler.update(camera, (from, to) => this.modelLength(from, to));
    }

    /** Places the next end under the crosshair, as one undoable step. Returns whether it did. */
    public addPoint(): boolean {
        if (!this.active) return false;

        // Probe again so the end lands exactly under the crosshair, not where
        // it was up to one probe interval ago.
        this.probe();
        const aim = this.aimPoint();
        if (!aim) return false;
        const aimModel = this.modelPoint ? this.aimModel : null;

        const before = this.getState();
        const after: RulerState = before.start && !before.end
            ? { ...before, end: aim, endModel: aimModel }
            : { start: aim, end: null, startModel: aimModel, endModel: null };
        this.setState(after);

        this.deps.onAction({
            description: after.end ? 'Ruler end' : 'Ruler start',
            undo: () => {
                this.setState(before);
            },
            redo: () => {
                this.setState(after);
            },
        });
        return true;
    }

    public getState(): RulerState {
        return { ...this.ruler.getPoints(), startModel: this.startModel, endModel: this.endModel };
    }

    public setState(state: RulerState): void {
        this.ruler.setPoints(state);
        this.startModel = state.startModel;
        this.endModel = state.endModel;
    }

    /** Removes the ruler, without recording it (Reset records its own step). */
    public clear(): void {
        this.setState({ start: null, end: null, startModel: null, endModel: null });
    }

    private probe(): void {
        this.lastProbe = performance.now();
        const hit = this.deps.probeModel();
        this.modelPoint = hit ? this.deps.sceneToReal(hit.point) : null;
        this.aimModel = hit?.model ?? null;
    }

    private aimPoint(): THREE.Vector3 | null {
        if (!this.active) return null;
        return (this.modelPoint ?? this.surface)?.clone() ?? null;
    }

    /**
     * The model the ruler is read against: the first one an end is on (the
     * aimed one while the second end is live), else the fallback. A model
     * since removed from the scene gives no reading.
     */
    private referenceModel(): THREE.Object3D | null {
        const live = this.ruler.getPoints().end === null && this.modelPoint ? this.aimModel : null;
        const touched = this.startModel ?? this.endModel ?? live;
        if (touched) return touched.parent ? touched : null;
        return this.deps.fallbackModel();
    }

    /**
     * Distance between two real-world points read in the reference model's
     * own frame, in metres at its real size; null without a known size.
     */
    private modelLength(from: THREE.Vector3, to: THREE.Vector3): number | null {
        const model = this.referenceModel();
        const scale = model ? modelMetresPerUnit(model) : null;
        if (!model || scale === null) return null;

        this.rig.updateWorldMatrix(true, false);
        model.updateWorldMatrix(true, false);
        const realToModel = model.matrixWorld.clone().invert().multiply(this.rig.matrixWorld);
        return from.clone().applyMatrix4(realToModel).distanceTo(to.clone().applyMatrix4(realToModel)) * scale;
    }
}

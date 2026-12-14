import * as THREE from 'three';
import type { HintIconName } from '../ui/hintIcon.js';
import type { HintMessage } from '../ui/hintMessages.js';

/** Device tracking, from the XR viewer pose: none (lost), or orientation only (limited). */
export type TrackingState = 'ok' | 'limited' | 'lost';
/** Why a tap did not place the model. */
export type PlacementRefusal = 'loading' | 'no-surface' | 'too-far';

export interface HelpMonitorDeps {
    /** Shows an alert (queued behind the hint on screen); false if alerts are silenced. */
    alert(id: string, message: HintMessage): boolean;
    /** The problem an alert was about went away. */
    retract(id: string): void;
}

/** What the monitor looks at, once per frame. */
export interface HelpFrame {
    now: number;
    /** An AR session is presenting: off session, the monitor sleeps. */
    presenting: boolean;
    /** The scan found a surface the models can be placed on. */
    mappingComplete: boolean;
    tracking: TrackingState;
    /** The camera the screen shows (scene space, matrices up to date). */
    camera: THREE.Camera;
    /** Placed models. */
    models: readonly THREE.Object3D[];
    /** Scene units per real metre (the rig scale). */
    rigScale: number;
    /** A gesture or the guided tour holds the user's attention: no out-of-view alert then. */
    busy: boolean;
}

/** The scan's own coaching suggests where to aim at 7 s; past this, the alert troubleshoots. */
const SCAN_SLOW_MS = 20000;
/** Tracking bad this long (not a single dropped frame) before the alert. */
const TRACKING_BAD_MS = 1500;
/** Tracking good again this long before its alert is taken back. */
const TRACKING_BACK_MS = 1000;
/** Refused placement taps within this window that make the user stuck. */
const REFUSAL_WINDOW_MS = 15000;
const REFUSALS_STUCK = 3;
/** Every placed model out of view this long before the alert. */
const OFFSCREEN_MS = 4000;
/** The out-of-view test walks every model's meshes: a few times a second is enough. */
const OFFSCREEN_CHECK_MS = 400;
/** The same alert does not come back sooner than this. */
const COOLDOWN_MS = 45000;

/** Every alert but `model-offscreen`, whose text depends on where the model is. */
export const ALERTS = {
    'scan-slow': {
        icon: 'surface',
        title: 'No surface found',
        text: 'Step back about 1 m, add light and aim at a textured floor or table.',
    },
    'tracking-lost': {
        icon: 'camera-off',
        title: 'Tracking lost',
        text: 'Move slowly and aim at a well-lit area with some texture.',
    },
    'tracking-limited': {
        icon: 'shake',
        title: 'Unstable tracking',
        text: 'Move more slowly, and add light if you can.',
    },
    'place-loading': {
        icon: 'loading',
        title: 'Model still loading',
        text: 'Wait a moment, then tap again.',
    },
    'place-no-surface-stuck': {
        icon: 'surface',
        title: 'No surface under the ring',
        text: 'Aim at the floor or a table and sweep slowly until the preview appears.',
    },
    'place-too-far': {
        icon: 'distance',
        title: 'Surface too far',
        text: 'Walk closer, to within 5 m.',
    },
} satisfies Record<string, HintMessage>;

/** Where the model is from the device, for the out-of-view alert. */
type Direction = 'left' | 'right' | 'up' | 'down' | 'behind';
const DIRECTIONS: Record<Direction, { icon: HintIconName; text: string }> = {
    left: { icon: 'arrow-left', text: 'Turn left' },
    right: { icon: 'arrow-right', text: 'Turn right' },
    up: { icon: 'arrow-up', text: 'Look up' },
    down: { icon: 'arrow-down', text: 'Look down' },
    behind: { icon: 'turn-around', text: 'Turn around' },
};

/** The out-of-view alert: an arrow the way to turn, and the distance in real metres. */
export function offscreenAlert(direction: Direction, metres: number, modelCount = 1): HintMessage {
    const { icon, text } = DIRECTIONS[direction];
    return {
        icon,
        title: modelCount > 1 ? 'Models out of view' : 'Model out of view',
        text: `${text}: ${modelCount > 1 ? 'the nearest' : 'it'} is about ${metres.toFixed(1)} m away.`,
    };
}

/**
 * HelpMonitor: spots the user stuck on an AR problem and raises an alert
 * saying what to do. Pure logic: main feeds it a frame of state and a few
 * events, and shows what it raises through the HintToast (as alerts, which
 * end up in the ? as notifications).
 *
 * - Scan: no surface after 20 s.
 * - Tracking: lost or limited for 1.5 s; the alert is taken back once it recovers.
 * - Placement: three refused taps in 15 s, saying why (no surface, too far,
 *   still loading).
 * - Out of view: every placed model off screen for 4 s, saying which way the
 *   nearest one is; taken back once one is in view.
 *
 * Each alert waits 45 s before it may come back, so a problem that lasts
 * never nags.
 */
export class HelpMonitor {
    private readonly deps: HelpMonitorDeps;
    private readonly lastAlert = new Map<string, number>();

    private scanStart: number | null = null;
    private scanAlerted = false;

    private trackingBadSince: number | null = null;
    private trackingGoodSince: number | null = null;
    /** The tracking alert on screen or waiting, to take back on recovery. */
    private trackingAlert: string | null = null;

    private refusals: number[] = [];

    private lastOffscreenCheck = -Infinity;
    private offscreen = false;
    private offscreenSince: number | null = null;
    private offscreenAlerted = false;

    private readonly frustum = new THREE.Frustum();
    private readonly viewProjection = new THREE.Matrix4();
    private readonly box = new THREE.Box3();
    private readonly sphere = new THREE.Sphere();

    constructor(deps: HelpMonitorDeps) {
        this.deps = deps;
    }

    public tick(frame: HelpFrame): void {
        if (!frame.presenting) {
            this.reset();
            return;
        }
        this.checkScan(frame);
        this.checkTracking(frame);
        this.checkOffscreen(frame);
    }

    /** A tap meant to place the model did not. */
    public placementRefused(reason: PlacementRefusal, now = performance.now()): void {
        if (reason === 'loading') {
            this.alert('place-loading', ALERTS['place-loading'], now);
            return;
        }

        this.refusals = this.refusals.filter((time) => now - time < REFUSAL_WINDOW_MS);
        this.refusals.push(now);
        if (this.refusals.length < REFUSALS_STUCK) return;

        this.refusals = [];
        const id = reason === 'too-far' ? 'place-too-far' : 'place-no-surface-stuck';
        this.alert(id, ALERTS[id], now);
    }

    /** A model was placed: whatever was stopping placement is over. */
    public placementDone(): void {
        this.refusals = [];
        this.deps.retract('place-no-surface-stuck');
        this.deps.retract('place-too-far');
        this.deps.retract('place-loading');
    }

    // -------------------------------------------------------------------------
    // Detectors
    // -------------------------------------------------------------------------

    private checkScan(frame: HelpFrame): void {
        if (frame.mappingComplete) {
            if (this.scanAlerted) this.deps.retract('scan-slow');
            this.scanStart = null;
            this.scanAlerted = false;
            return;
        }

        this.scanStart ??= frame.now;
        if (!this.scanAlerted && frame.now - this.scanStart > SCAN_SLOW_MS) {
            this.scanAlerted = this.alert('scan-slow', ALERTS['scan-slow'], frame.now);
        }
    }

    private checkTracking(frame: HelpFrame): void {
        if (frame.tracking !== 'ok') {
            this.trackingGoodSince = null;
            this.trackingBadSince ??= frame.now;
            if (this.trackingAlert === null && frame.now - this.trackingBadSince > TRACKING_BAD_MS) {
                const id = frame.tracking === 'lost' ? 'tracking-lost' : 'tracking-limited';
                if (this.alert(id, ALERTS[id], frame.now)) this.trackingAlert = id;
            }
            return;
        }

        this.trackingBadSince = null;
        if (this.trackingAlert === null) return;
        this.trackingGoodSince ??= frame.now;
        if (frame.now - this.trackingGoodSince > TRACKING_BACK_MS) {
            this.deps.retract(this.trackingAlert);
            this.trackingAlert = null;
            this.trackingGoodSince = null;
        }
    }

    private checkOffscreen(frame: HelpFrame): void {
        if (!frame.mappingComplete || frame.models.length === 0) {
            this.clearOffscreen();
            return;
        }

        if (frame.now - this.lastOffscreenCheck >= OFFSCREEN_CHECK_MS) {
            this.lastOffscreenCheck = frame.now;
            this.offscreen = !this.anyModelInView(frame);
        }
        if (!this.offscreen) {
            this.clearOffscreen();
            return;
        }

        this.offscreenSince ??= frame.now;
        if (!this.offscreenAlerted && !frame.busy && frame.now - this.offscreenSince > OFFSCREEN_MS) {
            this.offscreenAlerted = this.alert('model-offscreen', () => this.offscreenMessage(frame), frame.now);
        }
    }

    private clearOffscreen(): void {
        if (this.offscreenAlerted) this.deps.retract('model-offscreen');
        this.offscreen = false;
        this.offscreenSince = null;
        this.offscreenAlerted = false;
    }

    // -------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------

    private boundsOf(model: THREE.Object3D): THREE.Sphere {
        return this.box.setFromObject(model).getBoundingSphere(this.sphere);
    }

    private anyModelInView(frame: HelpFrame): boolean {
        const { camera } = frame;
        this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        this.frustum.setFromProjectionMatrix(this.viewProjection);
        return frame.models.some((model) => this.frustum.intersectsSphere(this.boundsOf(model)));
    }

    /** Which way the nearest model is, from the device, and how far in real metres. */
    private offscreenMessage(frame: HelpFrame): HintMessage {
        const { camera } = frame;
        const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
        const nearest = new THREE.Vector3();
        let nearestDistance = Infinity;
        for (const model of frame.models) {
            const center = this.boundsOf(model).center;
            const distance = center.distanceTo(eye);
            if (distance < nearestDistance) {
                nearestDistance = distance;
                nearest.copy(center);
            }
        }

        // Camera space: x right, y up, the view looking down -z.
        const local = nearest.applyMatrix4(camera.matrixWorldInverse);
        let direction: Direction;
        if (local.z > 0 && Math.abs(local.x) < local.z) {
            direction = 'behind';
        } else if (Math.abs(local.x) >= Math.abs(local.y)) {
            direction = local.x > 0 ? 'right' : 'left';
        } else {
            direction = local.y > 0 ? 'up' : 'down';
        }
        // A scene length L appears as L / rigScale in the real world.
        return offscreenAlert(direction, nearestDistance / frame.rigScale, frame.models.length);
    }

    /** Raises an alert unless the same one was raised recently. */
    private alert(id: string, message: HintMessage | (() => HintMessage), now: number): boolean {
        const last = this.lastAlert.get(id);
        if (last !== undefined && now - last < COOLDOWN_MS) return false;
        const shown = this.deps.alert(id, typeof message === 'function' ? message() : message);
        if (shown) this.lastAlert.set(id, now);
        return shown;
    }

    /** Off session: every detector starts over at the next session. */
    private reset(): void {
        this.scanStart = null;
        this.scanAlerted = false;
        this.trackingBadSince = null;
        this.trackingGoodSince = null;
        this.trackingAlert = null;
        this.refusals = [];
        this.offscreen = false;
        this.offscreenSince = null;
        this.offscreenAlerted = false;
    }
}

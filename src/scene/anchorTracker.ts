import * as THREE from 'three';

/** Below these, an anchor update is tracking noise, not a map correction. */
const MIN_TRANSLATION = 0.0002; // metres
const MIN_ROTATION = 0.0005; // radians

interface AnchorEntry {
    /** The live anchor, once created; null while pending or unsupported. */
    anchor: XRAnchor | null;
    /** Real pose to anchor on the next frame; null once requested. */
    pending: THREE.Matrix4 | null;
    /** The anchor's real pose as last applied: corrections are measured from it. */
    last: THREE.Matrix4;
    /** Bumped on every request, so a late anchor for a stale request is dropped. */
    generation: number;
}

/**
 * AnchorTracker: keeps placed objects locked to the real world with WebXR
 * anchors.
 *
 * The device refines its map of the room as it tracks: a pose taken from a
 * hit test stays fixed in the reference space while the real table it was on
 * moves in it, so a model placed there slowly slides off. An anchor follows
 * those corrections. Each frame, the tracker reports how far each anchor moved
 * since the last frame, as a rigid real-world transform, and the owner moves
 * its object by it.
 *
 * Anchors can only be created inside an XR frame, so a request (taken from a
 * tap) is created on the next {@link update}. Without anchor support (the
 * feature is optional), requests are ignored and objects stay where placed.
 */
export class AnchorTracker {
    private entries = new Map<THREE.Object3D, AnchorEntry>();
    private supported: boolean | null = null;

    /**
     * Anchors an object on a real-world pose (reference-space coordinates),
     * replacing its previous anchor: call it whenever the object is placed or
     * moved somewhere else on purpose.
     */
    public request(object: THREE.Object3D, position: THREE.Vector3, rotation: THREE.Quaternion): void {
        if (this.supported === false) return;

        const pose = new THREE.Matrix4().compose(position, rotation, new THREE.Vector3(1, 1, 1));
        const previous = this.entries.get(object);
        previous?.anchor?.delete();
        this.entries.set(object, {
            anchor: null,
            pending: pose,
            last: pose.clone(),
            generation: (previous?.generation ?? 0) + 1,
        });
    }

    /** Stops tracking an object (removed from the scene). */
    public release(object: THREE.Object3D): void {
        this.entries.get(object)?.anchor?.delete();
        this.entries.delete(object);
    }

    /** Drops every anchor: they die with the XR session. */
    public clear(): void {
        for (const entry of this.entries.values()) {
            entry.anchor?.delete();
        }
        this.entries.clear();
        this.supported = null;
    }

    /** Number of objects held by a live anchor (debug). */
    public get anchoredCount(): number {
        let count = 0;
        for (const entry of this.entries.values()) {
            if (entry.anchor) count++;
        }
        return count;
    }

    /**
     * Creates the pending anchors, then calls `onCorrection` for every object
     * whose anchor moved, with the real-world transform `delta` that takes
     * its previous pose to the new one (new = delta * previous).
     */
    public update(
        frame: XRFrame,
        referenceSpace: XRReferenceSpace,
        onCorrection: (object: THREE.Object3D, delta: THREE.Matrix4) => void,
    ): void {
        if (this.supported === null) {
            this.supported = typeof frame.createAnchor === 'function';
            if (!this.supported) {
                console.info('[anchors] WebXR anchors unavailable: placed models are not re-anchored.');
                this.entries.clear();
            }
        }
        if (!this.supported) return;

        for (const [object, entry] of this.entries) {
            if (entry.pending) {
                this.create(frame, referenceSpace, object, entry);
                continue;
            }
            if (!entry.anchor) continue;
            // Not tracked this frame (tracking lost): keep the last pose.
            if (frame.trackedAnchors && !frame.trackedAnchors.has(entry.anchor)) continue;

            const pose = frame.getPose(entry.anchor.anchorSpace, referenceSpace);
            if (!pose) continue;

            const current = new THREE.Matrix4().fromArray(pose.transform.matrix);
            const delta = current.clone().multiply(entry.last.clone().invert());
            if (!isSignificant(delta)) continue;

            entry.last.copy(current);
            onCorrection(object, delta);
        }
    }

    private create(
        frame: XRFrame,
        referenceSpace: XRReferenceSpace,
        object: THREE.Object3D,
        entry: AnchorEntry,
    ): void {
        const position = new THREE.Vector3();
        const rotation = new THREE.Quaternion();
        entry.pending!.decompose(position, rotation, new THREE.Vector3());
        entry.pending = null;
        const { generation } = entry;

        const transform = new XRRigidTransform(
            { x: position.x, y: position.y, z: position.z },
            { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w },
        );
        frame.createAnchor!(transform, referenceSpace).then(
            (anchor) => {
                const current = this.entries.get(object);
                if (current && current.generation === generation) {
                    current.anchor = anchor;
                } else {
                    // Re-requested or released meanwhile.
                    anchor.delete();
                }
            },
            (error: unknown) => {
                console.warn('[anchors] Could not create an anchor:', error);
            },
        );
    }
}

function isSignificant(delta: THREE.Matrix4): boolean {
    const translation = new THREE.Vector3();
    const rotation = new THREE.Quaternion();
    delta.decompose(translation, rotation, new THREE.Vector3());
    const angle = 2 * Math.acos(Math.min(1, Math.abs(rotation.w)));
    return translation.length() > MIN_TRANSLATION || angle > MIN_ROTATION;
}

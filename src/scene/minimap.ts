import * as THREE from 'three';
import { PICK_LAYER } from './picking.js';
import { getAssemblyInfo, pieceMeshes, pieceOf } from './assemblyTree.js';
import type { SceneFocus } from './sceneFocus.js';
import { MinimapPanel } from '../ui/minimapPanel.js';
import type { MinimapCorner, MinimapSearchHit } from '../ui/minimapPanel.js';

/** The plane the map shows: XZ looks down (top view), XY from the front, YZ from the side. */
export type MinimapAxis = 'XZ' | 'XY' | 'YZ';

export interface MinimapOptions {
    /** View axis; XZ (top view) by default. */
    axis?: MinimapAxis;
    /** Side of the square map, in CSS pixels; 160 by default. */
    size?: number;
    /** Screen corner of the panel; top right (under Undo / Redo) by default. */
    corner?: MinimapCorner;
}

export interface MinimapDeps {
    /** Every model in the scene. */
    models(): THREE.Object3D[];
    /** The current piece selection. */
    selectedMeshes(): readonly THREE.Mesh[];
    /**
     * Selects a piece through the app's selection, as a tap on it would;
     * `replace` drops the previous selection first. `point` is where, on
     * screen, the piece was picked (CSS pixels), if anywhere.
     */
    selectMesh(mesh: THREE.Mesh, replace: boolean, point: { x: number; y: number } | null): void;
    /** Moves the AR view onto a point or an object. */
    focus: SceneFocus;
}

/** Looking direction and screen-up of the map camera, per axis. */
const AXES: Record<MinimapAxis, { dir: THREE.Vector3; up: THREE.Vector3 }> = {
    XZ: { dir: new THREE.Vector3(0, -1, 0), up: new THREE.Vector3(0, 0, -1) },
    XY: { dir: new THREE.Vector3(0, 0, -1), up: new THREE.Vector3(0, 1, 0) },
    YZ: { dir: new THREE.Vector3(-1, 0, 0), up: new THREE.Vector3(0, 1, 0) },
};
const AXIS_ORDER: MinimapAxis[] = ['XZ', 'XY', 'YZ'];

/**
 * Layer the selected meshes join for the map's highlight pass only. Not 1 (the
 * pick layer) nor 2 (WebXR's right-eye layer).
 */
const SELECTION_LAYER = 5;
/** Model changes (add, remove, move, explode, hide) are looked for every this many frames. */
const CONTENT_CHECK_FRAMES = 15;
/** Room around the content in the global view. */
const FIT_MARGIN = 1.2;
/** Smallest map half height, scene units. */
const MIN_HALF = 0.05;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 200;
/** In the global view, the map refits once the device leaves this share of it. */
const REFIT_EDGE = 0.9;
const MAX_SEARCH_HITS = 8;

const BACKGROUND = 0x14161c;
const BACKGROUND_ALPHA = 0.8;
const PART_COLOR = 0x9aa3ad;
/** The selection's orange, as on the models. */
const SELECTION_COLOR = 0xff6600;
const VIEW_COLOR = 0x4fc3f7;
/** Device marker radius, as a share of the map half height. */
const MARKER_SIZE = 0.05;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** False if the object or one of its ancestors is hidden (e.g. a hidden piece). */
function isShown(object: THREE.Object3D): boolean {
    for (let curr: THREE.Object3D | null = object; curr; curr = curr.parent) {
        if (!curr.visible) return false;
    }
    return true;
}

/** A shown mesh of a node: its own piece's first, else the first in its subtree. */
function firstShownMesh(node: THREE.Object3D): THREE.Mesh | null {
    const candidates: THREE.Mesh[] = getAssemblyInfo(node)?.piece ? pieceMeshes(node) : [];
    if (candidates.length === 0) {
        node.traverse((child) => {
            if (child instanceof THREE.Mesh) candidates.push(child as THREE.Mesh);
        });
    }
    return candidates.find((mesh) => isShown(mesh)) ?? null;
}

/**
 * Minimap: an orthographic overview of the scene in a screen corner, with the
 * device's position and field of view, the selection in orange, and search.
 *
 * Drawn by the app's own renderer, in the same WebGL context (geometry is
 * never uploaded twice): the models are rendered flat (`overrideMaterial`,
 * pick layer only, so no preview, reticle, shadow receiver or ruler) into a
 * small render target, only when something changed; each frame then copies
 * it into the corner with viewport + scissor, and draws the view footprint on
 * top. In session, the XR framebuffer is cleared every frame, hence the
 * render target: it keeps the map without redrawing the models.
 *
 * Taps: on a piece, select it (the app's selection) and frame it; elsewhere,
 * bring that point in front of the device. One finger pans the map, two zoom
 * it, and its buttons switch the axis, go back to the global view, search a
 * part by name or #id, and show / hide it.
 */
export class Minimap {
    private readonly deps: MinimapDeps;
    private readonly panel: MinimapPanel;
    private renderer: THREE.WebGLRenderer | null = null;
    private scene: THREE.Scene | null = null;
    private mainCamera: THREE.Camera | null = null;

    private axis: MinimapAxis;
    private readonly camera = new THREE.OrthographicCamera();
    private renderTarget: THREE.WebGLRenderTarget | null = null;
    private readonly partMaterial = new THREE.MeshBasicMaterial({ color: PART_COLOR, side: THREE.DoubleSide });
    /** Drawn over everything: a selected piece shows even under another. */
    private readonly selectionMaterial = new THREE.MeshBasicMaterial({
        color: SELECTION_COLOR,
        side: THREE.DoubleSide,
        depthTest: false,
    });

    // Composite: the map texture on a quad, then the view footprint over it.
    private readonly quadScene = new THREE.Scene();
    private readonly quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2);
    private readonly quadMaterial = new THREE.MeshBasicMaterial({
        transparent: true,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
    });
    private readonly overlayScene = new THREE.Scene();
    private readonly footprintFill: THREE.Mesh;
    private readonly footprintLines: THREE.LineSegments;
    private readonly marker: THREE.Mesh;

    /** What the models cover, scene units. */
    private readonly contentBox = new THREE.Box3();
    /** Global view: centre on the map plane, half height, and the content's half depth along the axis. */
    private readonly fit = { center: new THREE.Vector3(), half: 1, depth: 1 };
    /** User pan (in global-view half heights) and zoom, relative to the global view. */
    private readonly viewOffset = new THREE.Vector2();
    private zoom = 1;
    /** Whether the map follows the global view (no pan / zoom since "global view"). */
    private autoFit = true;
    /** Node the map stays centred on after a search, until the user pans. */
    private tracked: THREE.Object3D | null = null;

    // The current map frame, from the state above (see applyCamera).
    private readonly viewCenter = new THREE.Vector3();
    private readonly right = new THREE.Vector3();
    private halfHeight = 1;
    private halfWidth = 1;

    private dirty = true;
    private checkContent = true;
    private frame = 0;
    private contentSignature = NaN;
    private selectionSignature = NaN;
    private searchHits: THREE.Object3D[] = [];

    private readonly raycaster = new THREE.Raycaster();
    private readonly tmp = new THREE.Vector3();

    constructor(deps: MinimapDeps, options: MinimapOptions = {}) {
        this.deps = deps;
        this.axis = options.axis ?? 'XZ';

        this.panel = new MinimapPanel({
            onTap: (x, y) => this.onTap(x, y),
            onPan: (dx, dy) => this.onPan(dx, dy),
            onZoom: (factor) => this.onZoom(factor),
            onNextAxis: () => {
                this.setAxis(AXIS_ORDER[(AXIS_ORDER.indexOf(this.axis) + 1) % AXIS_ORDER.length]);
            },
            onFitAll: () => this.fitAll(),
            onSearch: (query) => this.search(query),
            onSearchPick: (index) => this.pickSearchHit(index),
            onToggle: (open) => {
                if (open) this.invalidate();
            },
            onLayout: () => {
                // The aspect may have changed: the global view too.
                this.refit();
            },
        }, options.size ?? 160, options.corner ?? 'top-right');
        this.panel.setAxisLabel(this.axis);

        this.quadCamera.position.z = 1;
        this.quadCamera.updateMatrixWorld();
        this.quadScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.quadMaterial));

        const overlayMaterial = { depthTest: false, depthWrite: false, toneMapped: false, transparent: true };

        const fillGeometry = new THREE.BufferGeometry();
        fillGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(4 * 3), 3));
        fillGeometry.setIndex([0, 1, 2, 0, 2, 3]);
        this.footprintFill = new THREE.Mesh(fillGeometry, new THREE.MeshBasicMaterial({
            ...overlayMaterial, color: VIEW_COLOR, opacity: 0.18, side: THREE.DoubleSide,
        }));

        // The device to each footprint corner, then the footprint outline.
        const lineGeometry = new THREE.BufferGeometry();
        lineGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(16 * 3), 3));
        this.footprintLines = new THREE.LineSegments(lineGeometry, new THREE.LineBasicMaterial({
            ...overlayMaterial, color: VIEW_COLOR, opacity: 0.9,
        }));

        this.marker = new THREE.Mesh(new THREE.CircleGeometry(1, 20), new THREE.MeshBasicMaterial({
            ...overlayMaterial, color: 0xffffff,
        }));

        for (const object of [this.footprintFill, this.footprintLines, this.marker]) {
            object.frustumCulled = false;
            this.overlayScene.add(object);
        }
    }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * Hooks the minimap to the app's renderer, scene and main camera (the
     * screen's camera when no XR session presents), and its panel to the DOM.
     */
    public attach(
        renderer: THREE.WebGLRenderer,
        scene: THREE.Scene,
        mainCamera: THREE.Camera,
        parent: HTMLElement = document.body,
    ): void {
        this.renderer = renderer;
        this.scene = scene;
        this.mainCamera = mainCamera;
        this.panel.attach(parent);
        this.invalidate();
    }

    /**
     * Draws the minimap over the frame just rendered, and advances a focus
     * transition. Call once per frame, right after the main render, with the
     * frame's render target still bound.
     */
    public render(): void {
        this.deps.focus.tick(performance.now());

        const renderer = this.renderer;
        const scene = this.scene;
        if (!renderer || !scene || !this.panel.isShown) return;
        const rect = this.panel.viewRect;
        if (rect.width < 2 || rect.height < 2) return;

        // In session the XR layer is bound; its pixels map onto the whole screen.
        const target = renderer.getRenderTarget();
        const pixelsPerCss = target ? target.width / window.innerWidth : renderer.getPixelRatio();
        this.ensureRenderTarget(Math.round(rect.width * pixelsPerCss), Math.round(rect.height * pixelsPerCss));

        this.update();
        this.applyCamera();
        if (this.dirty) this.renderMap(renderer, scene);
        this.updateOverlay();
        this.composite(renderer, target, rect);
    }

    /**
     * Looks for changes worth redrawing the map: the selection every frame,
     * the models (added, removed, moved, exploded, hidden) every few frames,
     * and, in the global view, the device leaving the map. Called by render().
     */
    public update(): void {
        const selection = this.deps.selectedMeshes();
        const selectionSignature = selection.length === 0
            ? 0
            : selection.length * 7919 + selection[0].id + selection[selection.length - 1].id * 0.5;
        if (selectionSignature !== this.selectionSignature) {
            this.selectionSignature = selectionSignature;
            this.dirty = true;
        }

        if (this.checkContent || this.frame % CONTENT_CHECK_FRAMES === 0) {
            this.checkContent = false;
            const models = this.deps.models();
            const signature = this.computeContentSignature(models);
            if (signature !== this.contentSignature) {
                this.contentSignature = signature;
                this.contentBox.makeEmpty();
                for (const model of models) this.contentBox.expandByObject(model);
                this.refit();
            }
        }
        this.frame++;

        if (this.autoFit && this.deviceOutsideMap()) this.refit();
    }

    public setAxis(axis: MinimapAxis): void {
        this.axis = axis;
        this.panel.setAxisLabel(axis);
        this.fitAll();
    }

    /** Shows or hides the map (its button stays). */
    public setVisible(visible: boolean): void {
        this.panel.setOpen(visible);
        if (visible) this.invalidate();
    }

    /** The panel shows during the AR session only, as the rest of the in-app UI. */
    public setSessionActive(active: boolean): void {
        if (!active) this.deps.focus.cancel();
        this.panel.setSessionActive(active);
        this.invalidate();
    }

    /** Back to the global view: every model and the device. */
    public fitAll(): void {
        this.viewOffset.set(0, 0);
        this.zoom = 1;
        this.autoFit = true;
        this.tracked = null;
        this.refit();
    }

    /** Stops a focus transition where it is (a view gesture, an undo or a reset takes over). */
    public cancelTransition(): void {
        this.deps.focus.cancel();
    }

    public dispose(): void {
        this.deps.focus.cancel();
        this.panel.dispose();
        this.renderTarget?.dispose();
        this.renderTarget = null;
        this.partMaterial.dispose();
        this.selectionMaterial.dispose();
        this.quadMaterial.dispose();
        for (const scene of [this.quadScene, this.overlayScene]) {
            scene.traverse((object) => {
                if (object instanceof THREE.Mesh || object instanceof THREE.LineSegments) {
                    object.geometry.dispose();
                    (object.material as THREE.Material).dispose();
                }
            });
        }
        this.renderer = null;
        this.scene = null;
        this.mainCamera = null;
    }

    // -------------------------------------------------------------------------
    // Map frame
    // -------------------------------------------------------------------------

    private invalidate(): void {
        this.dirty = true;
        this.checkContent = true;
    }

    private aspect(): number {
        const rect = this.panel.viewRect;
        return rect.width > 0 && rect.height > 0 ? rect.width / rect.height : 1;
    }

    /** The camera the screen shows: the AR view in session, else the main camera. */
    private viewCamera(): THREE.Camera | null {
        const xrCamera = this.renderer?.xr.isPresenting ? this.renderer.xr.getCamera() : null;
        return xrCamera?.cameras[0] ?? this.mainCamera;
    }

    private devicePosition(target: THREE.Vector3): THREE.Vector3 | null {
        const view = this.viewCamera();
        return view ? target.setFromMatrixPosition(view.matrixWorld) : null;
    }

    /** Recomputes the global view: the content box and the device, seen along the axis. */
    private refit(): void {
        const { dir, up } = AXES[this.axis];
        const right = this.right.crossVectors(dir, up);

        const points: THREE.Vector3[] = [];
        const box = this.contentBox;
        if (!box.isEmpty()) {
            for (let i = 0; i < 8; i++) {
                points.push(new THREE.Vector3(
                    i & 1 ? box.max.x : box.min.x,
                    i & 2 ? box.max.y : box.min.y,
                    i & 4 ? box.max.z : box.min.z,
                ));
            }
        }
        const device = this.devicePosition(new THREE.Vector3());
        // The device is flattened onto the map plane: it sets no depth.
        const depthPoints = points.length > 0 ? [...points] : device ? [device] : [new THREE.Vector3()];
        if (device) points.push(device);
        if (points.length === 0) points.push(new THREE.Vector3());

        let minR = Infinity, maxR = -Infinity, minU = Infinity, maxU = -Infinity;
        for (const point of points) {
            const r = point.dot(right);
            const u = point.dot(up);
            minR = Math.min(minR, r); maxR = Math.max(maxR, r);
            minU = Math.min(minU, u); maxU = Math.max(maxU, u);
        }
        let minD = Infinity, maxD = -Infinity;
        for (const point of depthPoints) {
            const d = point.dot(dir);
            minD = Math.min(minD, d); maxD = Math.max(maxD, d);
        }

        this.fit.half = Math.max((maxU - minU) / 2, (maxR - minR) / 2 / this.aspect(), MIN_HALF) * FIT_MARGIN;
        this.fit.depth = (maxD - minD) / 2 + 0.01;
        this.fit.center
            .copy(right).multiplyScalar((minR + maxR) / 2)
            .addScaledVector(up, (minU + maxU) / 2)
            .addScaledVector(dir, (minD + maxD) / 2);

        if (this.tracked) this.centerOnTracked();
        this.dirty = true;
    }

    /** Places the map camera from the global view, the user's pan / zoom and the aspect. */
    private applyCamera(): void {
        const { dir, up } = AXES[this.axis];
        const right = this.right.crossVectors(dir, up);

        this.viewCenter.copy(this.fit.center)
            .addScaledVector(right, this.viewOffset.x * this.fit.half)
            .addScaledVector(up, this.viewOffset.y * this.fit.half);
        this.halfHeight = this.fit.half / this.zoom;
        this.halfWidth = this.halfHeight * this.aspect();

        // Outside the content, looking along the axis; the near plane clears it.
        const distance = this.fit.depth * 2 + 0.1;
        const camera = this.camera;
        camera.position.copy(this.viewCenter).addScaledVector(dir, -distance);
        camera.up.copy(up);
        camera.lookAt(this.viewCenter);
        camera.left = -this.halfWidth;
        camera.right = this.halfWidth;
        camera.top = this.halfHeight;
        camera.bottom = -this.halfHeight;
        camera.near = 0.05;
        camera.far = distance + this.fit.depth + 0.1;
        camera.updateProjectionMatrix();
        camera.updateMatrixWorld();
    }

    private deviceOutsideMap(): boolean {
        if (!this.devicePosition(this.tmp)) return false;
        const { up } = AXES[this.axis];
        this.tmp.sub(this.viewCenter);
        return Math.abs(this.tmp.dot(this.right)) > this.halfWidth * REFIT_EDGE ||
            Math.abs(this.tmp.dot(up)) > this.halfHeight * REFIT_EDGE;
    }

    /** Centres the map on the tracked node, zoomed so it fills about two thirds of it. */
    private centerOnTracked(): void {
        const node = this.tracked;
        if (!node) return;
        node.updateWorldMatrix(true, true);
        const box = new THREE.Box3().setFromObject(node);
        if (box.isEmpty()) return;

        const { dir, up } = AXES[this.axis];
        const right = this.right.crossVectors(dir, up);
        const offset = box.getCenter(new THREE.Vector3()).sub(this.fit.center);
        const radius = box.getBoundingSphere(new THREE.Sphere()).radius;
        this.viewOffset.set(offset.dot(right) / this.fit.half, offset.dot(up) / this.fit.half);
        this.zoom = clamp(this.fit.half / Math.max(radius * 1.5, MIN_HALF), MIN_ZOOM, MAX_ZOOM);
        this.autoFit = false;
        this.dirty = true;
    }

    /**
     * A cheap fingerprint of where every mesh is and whether it shows: it
     * changes when a model is placed, removed, moved, rescaled, exploded or
     * has a piece hidden.
     */
    private computeContentSignature(models: THREE.Object3D[]): number {
        let signature = models.length;
        let index = 0;
        for (const model of models) {
            model.traverse((child) => {
                if (!(child instanceof THREE.Mesh)) return;
                index++;
                const e = child.matrixWorld.elements;
                signature += index * (
                    e[12] * 1.31 + e[13] * 1.73 + e[14] * 2.39 + e[0] * 0.71 + e[5] * 0.37 +
                    (child.visible ? 0.5 : 0)
                );
            });
        }
        return signature;
    }

    // -------------------------------------------------------------------------
    // Rendering
    // -------------------------------------------------------------------------

    private ensureRenderTarget(width: number, height: number): void {
        if (width < 1 || height < 1) return;
        if (!this.renderTarget) {
            this.renderTarget = new THREE.WebGLRenderTarget(width, height, {
                minFilter: THREE.LinearFilter,
                magFilter: THREE.LinearFilter,
                generateMipmaps: false,
            });
            this.quadMaterial.map = this.renderTarget.texture;
            this.quadMaterial.needsUpdate = true;
            this.dirty = true;
        } else if (this.renderTarget.width !== width || this.renderTarget.height !== height) {
            this.renderTarget.setSize(width, height);
            this.dirty = true;
        }
    }

    /**
     * The models, flat, into the map texture; then the selection over them.
     * Shadow maps are not re-rendered for it, and everything the main render
     * relies on is put back.
     */
    private renderMap(renderer: THREE.WebGLRenderer, scene: THREE.Scene): void {
        const renderTarget = this.renderTarget;
        if (!renderTarget) return;

        const previousTarget = renderer.getRenderTarget();
        const xrEnabled = renderer.xr.enabled;
        const autoClear = renderer.autoClear;
        const shadowAutoUpdate = renderer.shadowMap.autoUpdate;
        const clearColor = renderer.getClearColor(new THREE.Color());
        const clearAlpha = renderer.getClearAlpha();
        const overrideMaterial = scene.overrideMaterial;
        const background = scene.background;
        const selected = this.deps.selectedMeshes();

        try {
            renderer.xr.enabled = false;
            renderer.shadowMap.autoUpdate = false;
            renderer.autoClear = true;
            renderer.setClearColor(BACKGROUND, BACKGROUND_ALPHA);
            scene.background = null;
            renderer.setRenderTarget(renderTarget);

            this.camera.layers.set(PICK_LAYER);
            scene.overrideMaterial = this.partMaterial;
            renderer.render(scene, this.camera);

            if (selected.length > 0) {
                for (const mesh of selected) mesh.layers.enable(SELECTION_LAYER);
                this.camera.layers.set(SELECTION_LAYER);
                scene.overrideMaterial = this.selectionMaterial;
                renderer.autoClear = false;
                renderer.render(scene, this.camera);
            }
        } finally {
            for (const mesh of selected) mesh.layers.disable(SELECTION_LAYER);
            this.camera.layers.set(0);
            scene.overrideMaterial = overrideMaterial;
            scene.background = background;
            renderer.setClearColor(clearColor, clearAlpha);
            renderer.shadowMap.autoUpdate = shadowAutoUpdate;
            renderer.autoClear = autoClear;
            renderer.xr.enabled = xrEnabled;
            renderer.setRenderTarget(previousTarget);
        }
        this.dirty = false;
    }

    /**
     * The device and its view footprint: each corner ray of the screen camera
     * meets the map plane (through the content), or is cut at a few map
     * sizes when it looks away from it; all flattened onto the map plane.
     */
    private updateOverlay(): void {
        const view = this.viewCamera();
        if (!view) return;
        const { dir } = AXES[this.axis];
        const flatten = (point: THREE.Vector3): THREE.Vector3 =>
            point.addScaledVector(dir, -this.tmp.copy(point).sub(this.viewCenter).dot(dir));

        const device = new THREE.Vector3().setFromMatrixPosition(view.matrixWorld);
        const reach = Math.max(this.halfWidth, this.halfHeight) * 4;
        const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => {
            const ray = new THREE.Vector3(x, y, 0).unproject(view).sub(device).normalize();
            const along = ray.dot(dir);
            let t = along !== 0 ? this.tmp.copy(this.viewCenter).sub(device).dot(dir) / along : -1;
            if (!(t > 0 && t < reach)) t = reach;
            return flatten(device.clone().addScaledVector(ray, t));
        });
        flatten(device);

        const fill = this.footprintFill.geometry.getAttribute('position') as THREE.BufferAttribute;
        corners.forEach((corner, i) => fill.setXYZ(i, corner.x, corner.y, corner.z));
        fill.needsUpdate = true;

        const lines = this.footprintLines.geometry.getAttribute('position') as THREE.BufferAttribute;
        corners.forEach((corner, i) => {
            const next = corners[(i + 1) % 4];
            lines.setXYZ(i * 2, device.x, device.y, device.z);
            lines.setXYZ(i * 2 + 1, corner.x, corner.y, corner.z);
            lines.setXYZ(8 + i * 2, corner.x, corner.y, corner.z);
            lines.setXYZ(8 + i * 2 + 1, next.x, next.y, next.z);
        });
        lines.needsUpdate = true;

        this.marker.position.copy(device);
        this.marker.quaternion.copy(this.camera.quaternion);
        this.marker.scale.setScalar(this.halfHeight * MARKER_SIZE);
    }

    /**
     * Copies the map into its corner of the frame, then the footprint over it.
     * Off session that is the canvas (CSS-pixel viewport); in session, the XR
     * layer, whose viewport and scissor live on the bound render target.
     */
    private composite(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null, rect: DOMRect): void {
        const xrEnabled = renderer.xr.enabled;
        const autoClear = renderer.autoClear;
        renderer.xr.enabled = false;
        renderer.autoClear = false;

        const draw = (): void => {
            renderer.render(this.quadScene, this.quadCamera);
            renderer.render(this.overlayScene, this.camera);
        };

        try {
            if (target) {
                const sx = target.width / window.innerWidth;
                const sy = target.height / window.innerHeight;
                const viewport = target.viewport.clone();
                const scissor = target.scissor.clone();
                const scissorTest = target.scissorTest;
                const x = Math.round(rect.left * sx);
                const y = Math.round((window.innerHeight - rect.bottom) * sy);
                const width = Math.round(rect.width * sx);
                const height = Math.round(rect.height * sy);
                target.viewport.set(x, y, width, height);
                target.scissor.set(x, y, width, height);
                target.scissorTest = true;
                try {
                    // Viewport and scissor are applied when the target is bound.
                    renderer.setRenderTarget(target);
                    draw();
                } finally {
                    target.viewport.copy(viewport);
                    target.scissor.copy(scissor);
                    target.scissorTest = scissorTest;
                    renderer.setRenderTarget(target);
                }
            } else {
                const viewport = renderer.getViewport(new THREE.Vector4());
                const scissor = renderer.getScissor(new THREE.Vector4());
                const scissorTest = renderer.getScissorTest();
                const y = window.innerHeight - rect.bottom;
                renderer.setViewport(rect.left, y, rect.width, rect.height);
                renderer.setScissor(rect.left, y, rect.width, rect.height);
                renderer.setScissorTest(true);
                try {
                    draw();
                } finally {
                    renderer.setViewport(viewport);
                    renderer.setScissor(scissor);
                    renderer.setScissorTest(scissorTest);
                }
            }
        } finally {
            renderer.autoClear = autoClear;
            renderer.xr.enabled = xrEnabled;
        }
    }

    // -------------------------------------------------------------------------
    // Interaction
    // -------------------------------------------------------------------------

    /** A tap on a piece selects and frames it; elsewhere it brings that point in front of the device. */
    private onTap(x: number, y: number): void {
        const rect = this.panel.viewRect;
        if (rect.width <= 0 || rect.height <= 0) return;
        const ndc = new THREE.Vector2(
            ((x - rect.left) / rect.width) * 2 - 1,
            1 - ((y - rect.top) / rect.height) * 2,
        );

        this.applyCamera();
        this.raycaster.setFromCamera(ndc, this.camera);
        this.raycaster.layers.set(PICK_LAYER);
        const hit = this.raycaster
            .intersectObjects(this.deps.models(), true)
            .find((h) => h.object instanceof THREE.Mesh && isShown(h.object));

        if (hit) {
            const mesh = hit.object as THREE.Mesh;
            this.deps.selectMesh(mesh, false, { x, y });
            this.deps.focus.focusObject(pieceOf(mesh) ?? mesh);
            return;
        }

        const { up } = AXES[this.axis];
        const point = this.viewCenter.clone()
            .addScaledVector(this.right, ndc.x * this.halfWidth)
            .addScaledVector(up, ndc.y * this.halfHeight);
        this.deps.focus.focusPoint(point);
    }

    private onPan(dx: number, dy: number): void {
        const rect = this.panel.viewRect;
        if (rect.height <= 0) return;
        const perPixel = (2 * this.halfHeight) / rect.height / this.fit.half;
        this.viewOffset.x -= dx * perPixel;
        this.viewOffset.y += dy * perPixel;
        this.autoFit = false;
        this.tracked = null;
        this.dirty = true;
    }

    private onZoom(factor: number): void {
        this.zoom = clamp(this.zoom * factor, MIN_ZOOM, MAX_ZOOM);
        this.autoFit = false;
        this.dirty = true;
    }

    /**
     * Assembly nodes (pieces and sub-assemblies) whose name contains the
     * query, case ignored, or whose id it is ("#12"). Names are the glTF
     * node names, the only part metadata the models carry.
     */
    private search(query: string): MinimapSearchHit[] {
        this.searchHits = [];
        const text = query.trim().toLowerCase();
        if (text === '') return [];
        const idMatch = /^#(\d+)$/.exec(text);
        const id = idMatch ? Number(idMatch[1]) : null;

        const models = this.deps.models();
        const hits: MinimapSearchHit[] = [];
        models.forEach((model, modelIndex) => {
            model.traverse((node) => {
                if (hits.length >= MAX_SEARCH_HITS) return;
                const info = getAssemblyInfo(node);
                if (!info) return;
                const matches = id !== null ? info.id === id : node.name.toLowerCase().includes(text);
                if (!matches) return;

                const where = models.length > 1 ? ` · model ${String(modelIndex + 1)}` : '';
                this.searchHits.push(node);
                hits.push({ label: node.name || `#${String(info.id)}`, detail: `#${String(info.id)}${where}` });
            });
        });
        return hits;
    }

    /** A search hit: selected (alone), framed in the AR view and centred on the map. */
    private pickSearchHit(index: number): void {
        const node = this.searchHits[index];
        if (!node) return;

        const mesh = firstShownMesh(node);
        if (mesh) this.deps.selectMesh(mesh, true, null);
        this.deps.focus.focusObject(node);
        this.tracked = node;
        this.centerOnTracked();
    }
}

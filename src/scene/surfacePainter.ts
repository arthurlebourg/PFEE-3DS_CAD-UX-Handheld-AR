import * as THREE from 'three';

/**
 * SurfacePainter: builds a surface map incrementally from hit-test points.
 *
 * As the user moves the phone over a surface, each hit-test position is stored
 * in a spatial grid (CELL_SIZE resolution). Cells are grouped by Y height into
 * "levels" (floor, table, …) and rendered as coloured quads, giving a
 * progressive "painting" effect.  The accumulated height levels are also used
 * to snap model placement so it lands flush on the real surface.
 */

/** Grid cell size in metres. */
const CELL_SIZE = 0.25;

/** Two Y values belong to the same height level when closer than this. */
const LEVEL_MERGE_THRESHOLD = 0.12;

/** Minimum number of cells before a level is considered stable for snapping. */
const SNAP_MIN_CELLS = 3;

/** Maximum vertical distance to snap to a level. */
const SNAP_MAX_DIST = 0.20;

/** Quad half-size drawn per cell (slightly smaller than CELL_SIZE for gaps). */
const QUAD_HALF = CELL_SIZE * 0.50;

const LEVEL_COLORS = [
    0x2979ff, // blue   – lowest  (floor)
    0xff6d00, // orange – mid     (table / desk)
    0xffd740, // amber  – high    (shelf)
    0x00e676, // green  – higher
    0xea80fc, // purple – highest
];
const QUAD_OPACITY = 0.40;

interface Cell {
    x: number; // grid index
    z: number; // grid index
    y: number; // average real-world Y (metres)
    count: number;
}

interface Level {
    y: number;        // representative Y height
    color: number;
    mesh: THREE.Mesh;
    dirty: boolean;   // geometry needs rebuild
    cells: Set<string>; // grid keys belonging to this level
}

export class SurfacePainter {
    public visible = false;

    private group: THREE.Group;
    private cells = new Map<string, Cell>();   // key = "gx,gz"
    private levels: Level[] = [];

    constructor(rig: THREE.Object3D) {
        this.group = new THREE.Group();
        this.group.visible = false;
        rig.add(this.group);
    }

    // ── Public API ────────────────────────────────────────────────────────────

    public setVisible(show: boolean): void {
        this.visible = show;
        this.group.visible = show;
    }

    /**
     * Feed a hit-test position (reference space) each frame.
     * Call regardless of whether the overlay is visible — data accumulates
     * silently and is ready for snapping even when the view is off.
     */
    public addPoint(point: THREE.Vector3): void {
        const gx = Math.round(point.x / CELL_SIZE);
        const gz = Math.round(point.z / CELL_SIZE);
        for (let dx = -1; dx <= 1; dx++) {
            for (let dz = -1; dz <= 1; dz++) {
                this.fillCell(gx + dx, gz + dz, point.y);
            }
        }
    }

    private fillCell(gx: number, gz: number, y: number): void {
        const key = `${gx},${gz}`;
        const existing = this.cells.get(key);
        if (existing) {
            // Running average of Y for this cell.
            existing.y = (existing.y * existing.count + y) / (existing.count + 1);
            existing.count++;

            // Update the level this cell belongs to.
            const level = this.levelForY(existing.y);
            if (level) level.dirty = true;
        } else {
            const cell: Cell = { x: gx, z: gz, y, count: 1 };
            this.cells.set(key, cell);
            this.assignToLevel(key, cell);
        }
    }

    /**
     * Snaps a hit-test position to the nearest stable height level.
     * Returns a new vector with the clamped Y, or the original if no level
     * is close enough or stable enough.
     */
    public snapToSurface(point: THREE.Vector3): THREE.Vector3 {
        let best: { y: number; dist: number } | null = null;

        for (const level of this.levels) {
            if (level.cells.size < SNAP_MIN_CELLS) continue;
            const dist = Math.abs(point.y - level.y);
            if (dist > SNAP_MAX_DIST) continue;
            if (!best || dist < best.dist) {
                best = { y: level.y, dist };
            }
        }

        if (!best) return point.clone();
        return new THREE.Vector3(point.x, best.y, point.z);
    }

    /** Rebuilds dirty level meshes. Call once per frame after addPoint(). */
    public update(): void {
        for (const level of this.levels) {
            if (level.dirty) {
                this.rebuildMesh(level);
                level.dirty = false;
            }
        }
    }

    /** Removes all accumulated data and meshes. */
    public clear(): void {
        for (const level of this.levels) {
            this.group.remove(level.mesh);
            level.mesh.geometry.dispose();
            (level.mesh.material as THREE.Material).dispose();
        }
        this.levels = [];
        this.cells.clear();
    }

    // ── Private helpers ───────────────────────────────────────────────────────

    private levelForY(y: number): Level | null {
        for (const level of this.levels) {
            if (Math.abs(level.y - y) <= LEVEL_MERGE_THRESHOLD) return level;
        }
        return null;
    }

    private assignToLevel(key: string, cell: Cell): void {
        let level = this.levelForY(cell.y);

        if (!level) {
            const colorIdx = Math.min(this.levels.length, LEVEL_COLORS.length - 1);
            const mat = new THREE.MeshBasicMaterial({
                color: LEVEL_COLORS[colorIdx],
                transparent: true,
                opacity: QUAD_OPACITY,
                side: THREE.DoubleSide,
                depthWrite: false,
            });
            const geo = new THREE.BufferGeometry();
            const mesh = new THREE.Mesh(geo, mat);
            mesh.renderOrder = 1;
            this.group.add(mesh);

            level = {
                y: cell.y,
                color: LEVEL_COLORS[colorIdx],
                mesh,
                dirty: false,
                cells: new Set(),
            };
            this.levels.push(level);

            // Keep levels sorted by Y so colour assignment stays consistent.
            this.levels.sort((a, b) => a.y - b.y);
            this.recolorLevels();
        }

        // Update the level's representative Y (running average).
        const n = level.cells.size;
        level.y = (level.y * n + cell.y) / (n + 1);
        level.cells.add(key);
        level.dirty = true;
    }

    /** Rebuilds a level's flat-quad geometry from its cells. */
    private rebuildMesh(level: Level): void {
        const positions: number[] = [];
        const indices: number[] = [];
        let vi = 0;

        for (const key of level.cells) {
            const cell = this.cells.get(key);
            if (!cell) continue;

            const cx = cell.x * CELL_SIZE;
            const cz = cell.z * CELL_SIZE;
            const cy = level.y; // all quads at the level's representative Y

            // Four corners of the quad (flat on XZ plane).
            positions.push(
                cx - QUAD_HALF, cy, cz - QUAD_HALF,
                cx + QUAD_HALF, cy, cz - QUAD_HALF,
                cx + QUAD_HALF, cy, cz + QUAD_HALF,
                cx - QUAD_HALF, cy, cz + QUAD_HALF,
            );
            indices.push(vi, vi + 1, vi + 2, vi, vi + 2, vi + 3);
            vi += 4;
        }

        level.mesh.geometry.dispose();
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        geo.setIndex(indices);
        level.mesh.geometry = geo;
    }

    /** Re-assigns colours after levels are re-sorted by Y. */
    private recolorLevels(): void {
        this.levels.forEach((level, i) => {
            const color = LEVEL_COLORS[Math.min(i, LEVEL_COLORS.length - 1)];
            level.color = color;
            (level.mesh.material as THREE.MeshBasicMaterial).color.setHex(color);
        });
    }
}

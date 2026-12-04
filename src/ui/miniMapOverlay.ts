export interface MiniMapPoint {
    x: number;
    z: number;
}

const SIZE_PX = 112;
const MIN_RANGE_M = 2.0;

/**
 * Head-up radar mini-map shown at the bottom-left when all placed models
 * leave the camera frustum, displaying the user and model(s) in red.
 */
export class MiniMapOverlay {
    private readonly root = document.createElement('div');
    private readonly canvas = document.createElement('canvas');
    private readonly ctx: CanvasRenderingContext2D;
    private visible = false;

    constructor(isDevMode = false) {
        this.root.className = 'ar-minimap' + (isDevMode ? ' dev' : '');

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        this.canvas.width = SIZE_PX * dpr;
        this.canvas.height = SIZE_PX * dpr;
        this.canvas.className = 'ar-minimap-canvas';
        this.root.appendChild(this.canvas);

        const ctx = this.canvas.getContext('2d');
        if (!ctx) throw new Error('2D context unavailable for MiniMapOverlay');
        this.ctx = ctx;
        this.ctx.scale(dpr, dpr);

        this.injectStyles();
    }

    public attach(parent: HTMLElement): void {
        parent.appendChild(this.root);
    }

    public update(
        show: boolean,
        userPos: MiniMapPoint,
        userForward: MiniMapPoint,
        models: MiniMapPoint[],
    ): void {
        if (show !== this.visible) {
            this.visible = show;
            this.root.classList.toggle('visible', show);
        }
        if (!show || models.length === 0) return;

        this.draw(userPos, userForward, models);
    }

    private draw(
        userPos: MiniMapPoint,
        userForward: MiniMapPoint,
        models: MiniMapPoint[],
    ): void {
        const ctx = this.ctx;
        const cx = SIZE_PX / 2;
        const cy = SIZE_PX / 2;
        const radius = cx - 10;

        ctx.clearRect(0, 0, SIZE_PX, SIZE_PX);

        // Normalize camera horizontal forward; fallback to -Z if looking straight up/down.
        let fx = userForward.x;
        let fz = userForward.z;
        const fLen = Math.hypot(fx, fz);
        if (fLen < 1e-4) {
            fx = 0;
            fz = -1;
        } else {
            fx /= fLen;
            fz /= fLen;
        }
        // Right vector in XZ: forward × up = (-fz, fx)
        const rx = -fz;
        const rz = fx;

        // Subtle radar ring
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(cx, cy, radius * 0.55, 0, Math.PI * 2);
        ctx.stroke();

        // Subtle FOV cone pointing up (camera forward)
        ctx.fillStyle = 'rgba(255, 59, 48, 0.16)';
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, radius * 0.85, -Math.PI / 2 - 0.45, -Math.PI / 2 + 0.45);
        ctx.closePath();
        ctx.fill();

        let maxDist = 0;
        let minDist = Infinity;
        for (const m of models) {
            const d = Math.hypot(m.x - userPos.x, m.z - userPos.z);
            if (d > maxDist) maxDist = d;
            if (d < minDist) minDist = d;
        }
        const range = Math.max(MIN_RANGE_M, maxDist * 1.2);
        const scale = radius / range;

        // Model markers in red with white outline
        for (const m of models) {
            const dx = m.x - userPos.x;
            const dz = m.z - userPos.z;
            const px = cx + (dx * rx + dz * rz) * scale;
            const py = cy - (dx * fx + dz * fz) * scale;

            ctx.fillStyle = '#ff3b30';
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(px, py, 5.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        }

        // User marker in red at center, pointing up
        ctx.fillStyle = '#ff3b30';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(cx, cy - 7);
        ctx.lineTo(cx + 5.5, cy + 5.5);
        ctx.lineTo(cx, cy + 2.5);
        ctx.lineTo(cx - 5.5, cy + 5.5);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Distance to nearest model
        ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`${minDist.toFixed(1)} m`, cx, SIZE_PX - 6);
    }

    private injectStyles(): void {
        const id = 'ar-minimap-styles';
        if (document.getElementById(id)) return;
        const style = document.createElement('style');
        style.id = id;
        style.textContent = `
            .ar-minimap {
                position: fixed;
                left: max(20px, env(safe-area-inset-left, 20px));
                bottom: max(20px, env(safe-area-inset-bottom, 20px));
                width: ${SIZE_PX}px;
                height: ${SIZE_PX}px;
                border-radius: 50%;
                background: rgba(15, 15, 20, 0.72);
                border: 1.5px solid rgba(255, 255, 255, 0.25);
                box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
                backdrop-filter: blur(8px);
                -webkit-backdrop-filter: blur(8px);
                pointer-events: none;
                z-index: 940;
                opacity: 0;
                transition: opacity 0.2s ease;
            }
            .ar-minimap.dev {
                bottom: 84px;
            }
            .ar-minimap.visible {
                opacity: 1;
            }
            .ar-minimap-canvas {
                width: 100%;
                height: 100%;
                display: block;
            }
        `;
        document.head.appendChild(style);
    }
}

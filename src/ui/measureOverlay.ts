import type { AimTarget, NextEnd } from '../scene/measureTool.js';

const HINTS: Record<NextEnd, string> = {
    first: 'Tap + to place the first end',
    second: 'Tap + to place the second end',
    new: 'Tap + to start a new ruler',
};
const NO_TARGET_HINT = 'Aim at a part or a surface';

/**
 * MeasureOverlay: the Measure state's aim marks and hint.
 *
 * A discreet grey dot at the screen centre is what the user aims with; a blue
 * dot shows where the next end would land (on the outline when snapped), and
 * a faint line links the two. The hint above the toolbar says what + will do.
 * Purely visual: pointer-events none, the touches go through to the scene.
 */
export class MeasureOverlay {
    private readonly crosshair = document.createElement('div');
    private readonly target = document.createElement('div');
    private readonly link = document.createElement('div');
    private readonly hint = document.createElement('div');

    private hintText = '';
    private visible = false;

    constructor() {
        this.crosshair.className = 'ar-measure-crosshair';
        this.target.className = 'ar-measure-target';
        this.link.className = 'ar-measure-link';
        this.hint.className = 'ar-measure-hint';
        this.setVisible(false);
        this.injectStyles();
    }

    public attach(parent: HTMLElement): void {
        parent.append(this.link, this.crosshair, this.target, this.hint);
    }

    public setVisible(visible: boolean): void {
        this.visible = visible;
        this.crosshair.classList.toggle('visible', visible);
        this.hint.classList.toggle('visible', visible);
        if (!visible) this.place(null);
    }

    /** Per frame: `aim` is where the next end would land, in CSS pixels (null: nothing aimed). */
    public update(target: AimTarget, nextEnd: NextEnd, aim: { x: number; y: number } | null): void {
        this.place(this.visible ? aim : null);

        const text = target === null ? NO_TARGET_HINT : HINTS[nextEnd];
        if (text !== this.hintText) {
            this.hintText = text;
            this.hint.textContent = text;
        }
    }

    /** Puts the blue dot on the aim and stretches the line to it from the centre. */
    private place(aim: { x: number; y: number } | null): void {
        this.target.style.display = aim ? 'block' : 'none';
        const dx = aim ? aim.x - window.innerWidth / 2 : 0;
        const dy = aim ? aim.y - window.innerHeight / 2 : 0;
        const length = Math.hypot(dx, dy);
        this.link.style.display = aim && length > 4 ? 'block' : 'none';
        if (!aim) return;
        this.target.style.transform = `translate(${String(aim.x)}px, ${String(aim.y)}px)`;
        this.link.style.width = `${String(length)}px`;
        this.link.style.transform = `rotate(${String(Math.atan2(dy, dx))}rad)`;
    }

    private injectStyles(): void {
        const id = 'ar-measure-overlay-styles';
        if (document.getElementById(id)) return;
        const style = document.createElement('style');
        style.id = id;
        style.textContent = `
            /* What the user aims with: discreet, at the screen centre. */
            .ar-measure-crosshair {
                position: absolute;
                left: 50%;
                top: 50%;
                width: 6px;
                height: 6px;
                margin: -3px 0 0 -3px;
                border-radius: 50%;
                background: rgba(200, 200, 200, 0.8);
                box-shadow: 0 0 3px rgba(0, 0, 0, 0.5);
                display: none;
                pointer-events: none;
                z-index: 950;
            }
            .ar-measure-crosshair.visible { display: block; }

            /* Where the next end would land. */
            .ar-measure-target {
                position: absolute;
                left: -6px;
                top: -6px;
                width: 12px;
                height: 12px;
                border-radius: 50%;
                background: #2f8bff;
                border: 2px solid #fff;
                box-sizing: border-box;
                box-shadow: 0 0 6px rgba(0, 0, 0, 0.45);
                display: none;
                pointer-events: none;
                z-index: 951;
            }

            /* From the centre to the blue dot. */
            .ar-measure-link {
                position: absolute;
                left: 50%;
                top: 50%;
                height: 1px;
                transform-origin: 0 50%;
                background: rgba(255, 255, 255, 0.55);
                display: none;
                pointer-events: none;
                z-index: 949;
            }

            .ar-measure-hint {
                position: absolute;
                left: 50%;
                bottom: calc(max(24px, env(safe-area-inset-bottom, 24px)) + 84px);
                transform: translateX(-50%);
                display: none;
                padding: 6px 12px;
                border-radius: 10px;
                background: rgba(15, 15, 20, 0.8);
                color: #fff;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                font-size: 13px;
                font-weight: 600;
                white-space: nowrap;
                pointer-events: none;
                z-index: 950;
            }
            .ar-measure-hint.visible { display: block; }
        `;
        document.head.appendChild(style);
    }
}

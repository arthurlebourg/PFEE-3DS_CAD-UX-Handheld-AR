/** How long the value stays readable once the fingers lift. */
const LINGER_MS = 800;

/**
 * ScaleIndicator: the perceived scale, as a percentage, while a pinch zooms.
 *
 * A pill at the top centre of the screen, where the fingers never cover it.
 * 100% is the size the models were placed at. It turns orange while the
 * scale sticks to exactly 100%. Purely visual: pointer-events none.
 */
export class ScaleIndicator {
    private root = document.createElement('div');
    private hideTimer: number | null = null;

    constructor() {
        this.injectStyles();
        this.root.className = 'ar-scale-indicator';
        this.root.setAttribute('aria-hidden', 'true');
    }

    public attach(parent: HTMLElement): void {
        parent.appendChild(this.root);
    }

    /** Shows the perceived scale (1 = 100%); `snapped` while it sticks to 100%. */
    public show(perceived: number, snapped: boolean): void {
        this.clearTimer();
        this.root.textContent = `${String(Math.round(perceived * 100))} %`;
        this.root.classList.add('visible');
        this.root.classList.toggle('snapped', snapped);
    }

    /** The zoom ended: the value fades out after a moment. */
    public release(): void {
        this.clearTimer();
        this.hideTimer = window.setTimeout(() => {
            this.hideTimer = null;
            this.hide();
        }, LINGER_MS);
    }

    public hide(): void {
        this.clearTimer();
        this.root.classList.remove('visible', 'snapped');
    }

    private clearTimer(): void {
        if (this.hideTimer !== null) {
            clearTimeout(this.hideTimer);
            this.hideTimer = null;
        }
    }

    private injectStyles(): void {
        const styleId = 'ar-scale-indicator-styles';
        if (document.getElementById(styleId)) return;

        const style = document.createElement('style');
        style.id = styleId;
        style.textContent = `
            .ar-scale-indicator {
                position: absolute;
                top: max(20px, env(safe-area-inset-top, 20px));
                left: 50%;
                transform: translateX(-50%);
                z-index: 1100;
                pointer-events: none;
                padding: 6px 14px;
                border-radius: 999px;
                border: 1px solid rgba(255, 255, 255, 0.35);
                background: rgba(15, 15, 20, 0.85);
                color: #fff;
                font-size: 15px;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                font-weight: 600;
                font-variant-numeric: tabular-nums;
                white-space: nowrap;
                opacity: 0;
                transition: opacity 200ms ease-out, color 120ms, border-color 120ms;
            }

            .ar-scale-indicator.visible { opacity: 1; }

            .ar-scale-indicator.snapped {
                color: #ffa500;
                border-color: #ffa500;
            }
        `;
        document.head.appendChild(style);
    }
}

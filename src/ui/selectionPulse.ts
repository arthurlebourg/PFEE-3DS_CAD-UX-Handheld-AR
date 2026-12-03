/** Length of the growing ring, in ms. */
const PULSE_MS = 380;
/** Vibration on a new selection, in ms: short enough to read as a tick. */
const PULSE_VIBRATION_MS = 12;

/**
 * SelectionPulse: feedback when a piece joins the selection.
 *
 * A ring in the UI accent colour grows and fades from the tap point, together
 * with a short vibration. Purely visual: pointer-events none, the
 * GestureRecognizer keeps the touch. Each pulse is its own element, so quick
 * successive taps each get theirs.
 */
export class SelectionPulse {
    private root = document.createElement('div');

    constructor() {
        this.injectStyles();
        this.root.className = 'ar-selection-pulse';
        this.root.setAttribute('aria-hidden', 'true');
    }

    public attach(parent: HTMLElement): void {
        parent.appendChild(this.root);
    }

    /** Plays the pulse at (x, y), in CSS pixels. */
    public play(x: number, y: number): void {
        navigator.vibrate?.(PULSE_VIBRATION_MS);

        const ring = document.createElement('div');
        ring.className = 'ar-sp-ring';
        ring.style.left = `${String(x)}px`;
        ring.style.top = `${String(y)}px`;
        ring.addEventListener('animationend', () => {
            ring.remove();
        }, { once: true });
        this.root.appendChild(ring);
        // Fallback if the animation never runs (reduced motion, hidden tab).
        window.setTimeout(() => {
            ring.remove();
        }, PULSE_MS + 200);
    }

    private injectStyles(): void {
        const styleId = 'ar-selection-pulse-styles';
        if (document.getElementById(styleId)) return;

        const style = document.createElement('style');
        style.id = styleId;
        style.textContent = `
            .ar-selection-pulse {
                position: fixed;
                inset: 0;
                z-index: 1100;
                pointer-events: none;
                overflow: hidden;
            }

            .ar-sp-ring {
                position: absolute;
                width: 96px;
                height: 96px;
                margin: -48px 0 0 -48px;
                border-radius: 50%;
                border: 3px solid #007bff;
                background: rgba(0, 123, 255, 0.18);
                box-shadow: 0 0 12px rgba(0, 123, 255, 0.5);
                transform: scale(0.15);
                opacity: 1;
                animation: ar-sp-grow ${String(PULSE_MS)}ms cubic-bezier(0.2, 0.7, 0.3, 1) forwards;
            }

            @keyframes ar-sp-grow {
                0%   { transform: scale(0.15); opacity: 1; }
                60%  { opacity: 0.8; }
                100% { transform: scale(1); opacity: 0; }
            }

            @media (prefers-reduced-motion: reduce) {
                .ar-sp-ring { animation-duration: 1ms; }
            }
        `;
        document.head.appendChild(style);
    }
}

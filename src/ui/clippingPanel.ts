type Axis = 'x' | 'y' | 'z';

interface ClippingPanelCallbacks {
    onToggle(active: boolean): void;
    onAxis(axis: Axis): void;
    onProgress(progress: number): void;
}

/**
 * ClippingPanel: floating UI that lets the user control the clipping plane.
 *
 *   ┌─────────────────────────────────┐
 *   │  [X]  [Y]  [Z]       [ ✕ close]│
 *   │  ════════════════════  slider   │
 *   └─────────────────────────────────┘
 *
 * Hidden by default; call show()/hide().
 */
export class ClippingPanel {
    private readonly root: HTMLDivElement;
    private readonly slider: HTMLInputElement;
    private readonly axisBtns: Record<Axis, HTMLButtonElement>;
    private readonly callbacks: ClippingPanelCallbacks;

    constructor(callbacks: ClippingPanelCallbacks) {
        this.callbacks = callbacks;

        this.root = document.createElement('div');
        this.root.className = 'ar-clip-panel';
        this.root.setAttribute('aria-label', 'Clipping plane controls');

        const header = document.createElement('div');
        header.className = 'ar-clip-header';

        // Axis buttons
        const axisGroup = document.createElement('div');
        axisGroup.className = 'ar-clip-axis-group';

        this.axisBtns = {} as Record<Axis, HTMLButtonElement>;
        for (const axis of ['x', 'y', 'z'] as Axis[]) {
            const btn = document.createElement('button');
            btn.className = 'ar-clip-axis-btn';
            btn.textContent = axis.toUpperCase();
            btn.addEventListener('pointerdown', (e) => {
                e.stopPropagation();
                this.setAxis(axis);
                this.callbacks.onAxis(axis);
            });
            this.axisBtns[axis] = btn;
            axisGroup.appendChild(btn);
        }

        // Close button
        const closeBtn = document.createElement('button');
        closeBtn.className = 'ar-clip-close-btn';
        closeBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"
            fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
        </svg>`;
        closeBtn.addEventListener('pointerdown', (e) => {
            e.stopPropagation();
            this.hide();
            this.callbacks.onToggle(false);
        });

        header.append(axisGroup, closeBtn);

        // Slider
        this.slider = document.createElement('input');
        this.slider.type = 'range';
        this.slider.className = 'ar-clip-slider';
        this.slider.min = '0';
        this.slider.max = '100';
        this.slider.value = '50';
        this.slider.addEventListener('input', (e) => {
            e.stopPropagation();
            const pct = parseInt(this.slider.value, 10) / 100;
            this.callbacks.onProgress(pct);
        });
        this.slider.addEventListener('pointerdown', (e) => e.stopPropagation());

        this.root.append(header, this.slider);
        this.root.style.display = 'none';

        this.injectStyles();
        this.setAxis('y');
    }

    public attach(parent: HTMLElement): void {
        parent.appendChild(this.root);
    }

    public show(): void {
        this.root.style.display = '';
        // Reset slider to middle
        this.slider.value = '50';
        this.callbacks.onProgress(0.5);
    }

    public hide(): void {
        this.root.style.display = 'none';
    }

    public get visible(): boolean {
        return this.root.style.display !== 'none';
    }

    private setAxis(axis: Axis): void {
        for (const [key, btn] of Object.entries(this.axisBtns) as [Axis, HTMLButtonElement][]) {
            btn.classList.toggle('active', key === axis);
        }
    }

    private injectStyles(): void {
        if (document.getElementById('ar-clip-styles')) return;
        const style = document.createElement('style');
        style.id = 'ar-clip-styles';
        style.textContent = `
.ar-clip-panel {
    position: fixed;
    bottom: 110px;
    left: 50%;
    transform: translateX(-50%);
    background: rgba(10,10,20,0.78);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    border: 1px solid rgba(255,255,255,0.12);
    border-radius: 20px;
    padding: 12px 16px 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 240px;
    z-index: 999;
    touch-action: none;
    user-select: none;
}
.ar-clip-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}
.ar-clip-axis-group {
    display: flex;
    gap: 6px;
}
.ar-clip-axis-btn {
    all: unset;
    width: 36px;
    height: 36px;
    border-radius: 10px;
    background: rgba(255,255,255,0.08);
    color: rgba(255,255,255,0.55);
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0.03em;
    text-align: center;
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
}
.ar-clip-axis-btn.active {
    background: #38bdf8;
    color: #0f172a;
}
.ar-clip-close-btn {
    all: unset;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    background: rgba(255,255,255,0.08);
    color: rgba(255,255,255,0.6);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background 0.15s;
}
.ar-clip-close-btn:active { background: rgba(255,255,255,0.18); }
.ar-clip-slider {
    -webkit-appearance: none;
    width: 100%;
    height: 6px;
    border-radius: 3px;
    background: rgba(255,255,255,0.15);
    outline: none;
    cursor: pointer;
}
.ar-clip-slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: #38bdf8;
    box-shadow: 0 0 0 4px rgba(56,189,248,0.25);
    cursor: grab;
}
.ar-clip-slider::-moz-range-thumb {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: #38bdf8;
    border: none;
}
        `;
        document.head.appendChild(style);
    }
}

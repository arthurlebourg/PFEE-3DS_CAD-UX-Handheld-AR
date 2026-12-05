const STORAGE_KEY = 'ar-hints-v2';
const DEFAULT_DURATION_MS = 10000;
const DISMISS_SWIPE_PX = 24;
const TAP_SLOP_PX = 8;
const DISMISS_ANIM_MS = 650;

/**
 * Lightweight toast for occasional contextual hints.
 * Stays up for 10 s or until the user taps or slides it away, then tucks itself
 * into the ? help button; show counts are persisted in localStorage so hints
 * never nag repeatedly.
 */
export class HintToast {
    private readonly el = document.createElement('div');
    private readonly textEl = document.createElement('span');
    private readonly isSuppressed: () => boolean;
    private readonly getHelpRect?: () => DOMRect | null;
    private counts: Record<string, number>;
    private timer: number | null = null;
    private dismissTimer: number | null = null;
    private flight: Animation | null = null;
    private dragStartX: number | null = null;
    private dragStartY: number | null = null;
    private dragBaseRect: DOMRect | null = null;
    private dragX = 0;
    private dragY = 0;

    constructor(
        isSuppressed: () => boolean = () => false,
        getHelpRect?: () => DOMRect | null,
    ) {
        this.isSuppressed = isSuppressed;
        this.getHelpRect = getHelpRect;
        this.counts = this.loadCounts();

        this.el.className = 'ar-hint-toast';
        this.el.setAttribute('role', 'status');
        this.el.setAttribute('aria-live', 'polite');

        const handle = document.createElement('span');
        handle.className = 'ar-hint-handle';
        handle.setAttribute('aria-hidden', 'true');
        this.el.append(this.textEl, handle);

        this.el.addEventListener('beforexrselect', (e) => e.preventDefault());
        this.bindDismissGesture();
        this.injectStyles();
    }

    public attach(parent: HTMLElement): void {
        parent.appendChild(this.el);
    }

    /**
     * Marks a hint as already known (e.g. when the user performs the gesture on
     * their own before the hint ever needed to show).
     */
    public markSeen(id: string, count = 1): void {
        if (this.isSuppressed()) return;
        if ((this.counts[id] ?? 0) >= count) return;
        this.counts[id] = count;
        this.saveCounts();
    }

    /**
     * Shows a hint if it hasn't exceeded `maxShows` and hints aren't suppressed
     * (e.g. during the guided tour).
     */
    public show(id: string, message: string, maxShows = 1, durationMs = DEFAULT_DURATION_MS): boolean {
        if (this.isSuppressed()) return false;

        const seen = this.counts[id] ?? 0;
        if (seen >= maxShows) return false;

        this.counts[id] = seen + 1;
        this.saveCounts();

        const wasFlying = this.el.classList.contains('dismissing-to-help');
        this.clearTimers();
        this.resetDrag();
        if (wasFlying) {
            this.el.classList.remove('dismissing-to-help', 'visible');
            void this.el.offsetWidth;
        }

        this.textEl.textContent = message;
        this.el.classList.add('visible');

        this.timer = window.setTimeout(() => {
            this.timer = null;
            this.dismiss();
        }, durationMs);
        return true;
    }

    /** Animates the toast toward the ? help button to show where hints live. */
    public dismiss(fromBaseRect?: DOMRect): void {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        if (!this.el.classList.contains('visible')) {
            this.hide();
            return;
        }

        const rect = fromBaseRect ?? this.el.getBoundingClientRect();
        // Start from wherever the finger left it, so the flight never jumps.
        const fromX = this.dragX;
        const fromY = this.dragY;
        const fromOpacity = Number(this.el.style.opacity || 1);
        this.dragStartX = null;
        this.dragStartY = null;
        this.dragBaseRect = null;
        this.dragX = 0;
        this.dragY = 0;
        this.el.classList.remove('dragging', 'visible');

        const helpRect = this.getHelpRect?.() ?? null;
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!helpRect || helpRect.width < 1 || rect.width < 1 || reducedMotion) {
            this.resetInlineStyles();
            return;
        }

        // Genie-like suction: scaling around the ? centre pulls the toast into it,
        // while the edge facing the ? pinches first into a funnel.
        const ox = helpRect.left + helpRect.width / 2 - rect.left;
        const oy = helpRect.top + helpRect.height / 2 - rect.top;
        const p = Math.min(100, Math.max(0, (ox / rect.width) * 100));
        const above = oy < rect.height / 2;
        const funnel = (k: number): string => {
            const a = `${(p - p * k).toFixed(1)}%`;
            const b = `${(p + (100 - p) * k).toFixed(1)}%`;
            return above
                ? `polygon(${a} 0%, ${b} 0%, 100% 100%, 0% 100%)`
                : `polygon(0% 0%, 100% 0%, ${b} 100%, ${a} 100%)`;
        };
        const drag = `translate(${fromX.toFixed(1)}px, ${fromY.toFixed(1)}px)`;

        this.el.classList.add('dismissing-to-help');
        this.resetInlineStyles();
        this.el.style.transformOrigin = `${ox.toFixed(1)}px ${oy.toFixed(1)}px`;
        this.flight?.cancel();
        this.flight = this.el.animate(
            [
                { transform: `${drag} scale(1, 1)`, clipPath: funnel(1), opacity: fromOpacity },
                { transform: 'translate(0px, 0px) scale(0.8, 0.95)', clipPath: funnel(0.3), opacity: 1, offset: 0.35 },
                { transform: 'translate(0px, 0px) scale(0.25, 0.45)', clipPath: funnel(0.08), opacity: 0.9, offset: 0.75 },
                { transform: 'translate(0px, 0px) scale(0.02, 0.02)', clipPath: funnel(0), opacity: 0 },
            ],
            { duration: DISMISS_ANIM_MS, easing: 'cubic-bezier(0.55, 0, 0.45, 1)', fill: 'forwards' },
        );

        if (this.dismissTimer !== null) clearTimeout(this.dismissTimer);
        this.dismissTimer = window.setTimeout(() => {
            this.dismissTimer = null;
            this.el.classList.remove('dismissing-to-help');
            this.flight?.cancel();
            this.flight = null;
        }, DISMISS_ANIM_MS);
    }

    /** Immediate hide (e.g. when leaving the AR session or opening Help). */
    public hide(): void {
        this.clearTimers();
        this.resetDrag();
        this.el.classList.remove('visible', 'dismissing-to-help');
    }

    private bindDismissGesture(): void {
        this.el.addEventListener('pointerdown', (e) => {
            if (!this.el.classList.contains('visible')) return;
            e.stopPropagation();
            this.dragBaseRect = this.el.getBoundingClientRect();
            this.dragStartX = e.clientX;
            this.dragStartY = e.clientY;
            this.dragX = 0;
            this.dragY = 0;
            this.el.setPointerCapture(e.pointerId);
            this.el.classList.add('dragging');
        });

        this.el.addEventListener('pointermove', (e) => {
            if (this.dragStartX === null || this.dragStartY === null) return;
            e.stopPropagation();
            this.dragX = Math.min(24, e.clientX - this.dragStartX);
            this.dragY = Math.min(12, e.clientY - this.dragStartY);
            const pull = Math.hypot(Math.min(0, this.dragX), Math.min(0, this.dragY));
            this.el.style.transform = `translate(${String(this.dragX)}px, ${String(this.dragY)}px)`;
            this.el.style.opacity = String(Math.max(0.45, 1 - pull / 160));
        });

        this.el.addEventListener('pointerup', (e) => {
            if (this.dragStartX === null || this.dragStartY === null) return;
            e.stopPropagation();
            const travel = Math.hypot(e.clientX - this.dragStartX, e.clientY - this.dragStartY);
            const shouldDismiss =
                travel < TAP_SLOP_PX ||
                this.dragY <= -DISMISS_SWIPE_PX ||
                this.dragX <= -DISMISS_SWIPE_PX * 1.5;
            const baseRect = this.dragBaseRect ?? undefined;
            if (shouldDismiss) {
                this.dismiss(baseRect);
            } else {
                this.resetDrag();
            }
        });

        this.el.addEventListener('pointercancel', (e) => {
            if (this.dragStartX === null) return;
            e.stopPropagation();
            this.resetDrag();
        });
    }

    private clearTimers(): void {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        if (this.dismissTimer !== null) {
            clearTimeout(this.dismissTimer);
            this.dismissTimer = null;
        }
        this.flight?.cancel();
        this.flight = null;
    }

    private resetDrag(): void {
        this.dragStartX = null;
        this.dragStartY = null;
        this.dragBaseRect = null;
        this.dragX = 0;
        this.dragY = 0;
        this.el.classList.remove('dragging');
        this.resetInlineStyles();
    }

    private resetInlineStyles(): void {
        this.el.style.transform = '';
        this.el.style.opacity = '';
        this.el.style.transformOrigin = '';
    }

    private loadCounts(): Record<string, number> {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            return raw ? (JSON.parse(raw) as Record<string, number>) : {};
        } catch {
            return {};
        }
    }

    private saveCounts(): void {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(this.counts));
        } catch {
            // Storage unavailable (private browsing): counts stay in memory for this session.
        }
    }

    private injectStyles(): void {
        if (document.getElementById('ar-hint-toast-styles')) return;
        const style = document.createElement('style');
        style.id = 'ar-hint-toast-styles';
        style.textContent = `
            .ar-hint-toast {
                position: fixed;
                top: calc(max(20px, env(safe-area-inset-top, 20px)) + 56px);
                left: max(16px, env(safe-area-inset-left, 16px));
                right: max(16px, env(safe-area-inset-right, 16px));
                max-width: 360px;
                margin: 0 auto;
                padding: 10px 16px 7px;
                border-radius: 18px;
                background: rgba(20, 20, 25, 0.8);
                border: 1px solid rgba(255, 255, 255, 0.2);
                color: rgba(255, 255, 255, 0.92);
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                font-size: 13px;
                line-height: 1.4;
                text-align: center;
                backdrop-filter: blur(10px);
                -webkit-backdrop-filter: blur(10px);
                box-shadow: 0 8px 32px 0 rgba(0, 0, 0, 0.3);
                z-index: 1050;
                pointer-events: none;
                touch-action: none;
                user-select: none;
                cursor: pointer;
                opacity: 0;
                transform: translateY(-12px);
                transition: opacity 0.25s ease, transform 0.25s cubic-bezier(0.2, 0.8, 0.2, 1);
                will-change: transform, opacity;
            }

            .ar-hint-toast.visible {
                opacity: 1;
                transform: translateY(0);
                pointer-events: auto;
            }

            .ar-hint-toast.dragging {
                transition: none;
            }

            .ar-hint-toast.dismissing-to-help {
                pointer-events: none;
                transition: none;
            }

            .ar-hint-handle {
                display: block;
                width: 32px;
                height: 3px;
                margin: 7px auto 0;
                border-radius: 999px;
                background: rgba(255, 255, 255, 0.3);
            }

            @media (prefers-reduced-motion: reduce) {
                .ar-hint-toast,
                .ar-hint-toast.dismissing-to-help {
                    transition: none;
                }
            }
        `;
        document.head.appendChild(style);
    }
}

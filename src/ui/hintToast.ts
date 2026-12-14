import { createHintIcon } from './hintIcon.js';
import type { HintKind, StoredHint } from './hintInbox.js';
import type { HintMessage } from './hintMessages.js';

const STORAGE_KEY = 'ar-hints-v2';
const DEFAULT_DURATION_MS = 10000;
/** Alerts stay a little longer: they are about something going wrong. */
const ALERT_DURATION_MS = 12000;
/** Pause between a hint leaving the screen and the next queued one. */
const QUEUE_GAP_MS = 350;
/** Most hints waiting; beyond, the oldest tips go straight to the inbox. */
const MAX_QUEUE = 4;
const DISMISS_SWIPE_PX = 24;
const TAP_SLOP_PX = 8;
const DISMISS_ANIM_MS = 800;
/** Share of the animation spent folding the toast onto its icon, before the icon flies. */
const FOLD_UNTIL = 0.32;
/** Share at which the icon reaches the ? (and the ? swallows it). */
const ARRIVE_AT = 0.88;
/** Size of the icon once in the ?, relative to its size on the toast. */
const LANDED_SCALE = 0.55;
/** Room left around the toast by its clip before it folds, so its shadow is not cut. */
const SHADOW_ROOM_PX = 40;

/** A hint accepted for showing, on screen or waiting its turn. */
interface QueuedHint {
    id: string;
    message: HintMessage;
    kind: HintKind;
    durationMs: number;
}

/**
 * Lightweight toast for occasional contextual hints and alerts.
 *
 * One at a time: a hint arriving while another is up waits in a queue, alerts
 * ahead of tips (an alert also sends a tip on screen away early). Each stays
 * up for 10 s (12 s for an alert) or until the user taps or slides it away,
 * then folds onto its icon, which flies into the ? help button; once there it
 * is handed to onStored, which keeps it as a notification. Show counts are
 * persisted in localStorage so hints never nag repeatedly.
 */
export class HintToast {
    private readonly el = document.createElement('div');
    private readonly iconEl = document.createElement('span');
    private readonly bodyEl = document.createElement('span');
    private readonly titleEl = document.createElement('span');
    private readonly textEl = document.createElement('span');
    private readonly handleEl = document.createElement('span');
    private readonly isSuppressed: (kind: HintKind) => boolean;
    private readonly getHelpRect?: () => DOMRect | null;
    private readonly onStored?: (hint: Omit<StoredHint, 'read'>, landed: boolean) => void;
    private counts: Record<string, number>;
    /** The hint on screen, those waiting, and the one flying to the ?. */
    private current: QueuedHint | null = null;
    private queue: QueuedHint[] = [];
    private landing: QueuedHint | null = null;
    private timer: number | null = null;
    private dismissTimer: number | null = null;
    private arriveTimer: number | null = null;
    private nextTimer: number | null = null;
    /** The toast folding and flying to the ?, and its text and handle fading. */
    private flights: Animation[] = [];
    private dragStartX: number | null = null;
    private dragStartY: number | null = null;
    private dragX = 0;
    private dragY = 0;

    constructor(
        isSuppressed: (kind: HintKind) => boolean = () => false,
        getHelpRect?: () => DOMRect | null,
        /**
         * A hint left the screen and is kept as a notification: `landed` when
         * it flew into the ? (time for the ? to react), false when set aside
         * without flying (reduced motion, Help opened, queue overflow).
         */
        onStored?: (hint: Omit<StoredHint, 'read'>, landed: boolean) => void,
    ) {
        this.isSuppressed = isSuppressed;
        this.getHelpRect = getHelpRect;
        this.onStored = onStored;
        this.counts = this.loadCounts();

        this.el.className = 'ar-hint-toast';
        this.el.setAttribute('role', 'status');
        this.el.setAttribute('aria-live', 'polite');

        this.bodyEl.className = 'ar-hint-body';
        this.titleEl.className = 'ar-hint-title';
        this.textEl.className = 'ar-hint-text';
        this.bodyEl.append(this.titleEl, this.textEl);
        this.handleEl.className = 'ar-hint-handle';
        this.handleEl.setAttribute('aria-hidden', 'true');
        this.el.append(this.iconEl, this.bodyEl, this.handleEl);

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
        if (this.isSuppressed('tip')) return;
        if ((this.counts[id] ?? 0) >= count) return;
        this.counts[id] = count;
        this.saveCounts();
    }

    /**
     * Shows a hint, or queues it behind the one on screen, if it hasn't
     * exceeded `maxShows` and its kind isn't suppressed (e.g. during the
     * guided tour). Returns whether it will show; a hint already on screen or
     * waiting counts as showing, and is not counted twice.
     */
    public show(
        id: string,
        message: HintMessage,
        maxShows = 1,
        durationMs?: number,
        kind: HintKind = 'tip',
    ): boolean {
        if (this.isSuppressed(kind)) return false;
        if (this.current?.id === id || this.queue.some((hint) => hint.id === id)) return true;

        const seen = this.counts[id] ?? 0;
        if (seen >= maxShows) return false;
        this.counts[id] = seen + 1;
        this.saveCounts();

        const hint: QueuedHint = {
            id,
            message,
            kind,
            durationMs: durationMs ?? (kind === 'alert' ? ALERT_DURATION_MS : DEFAULT_DURATION_MS),
        };
        if (!this.current && this.dismissTimer === null && this.nextTimer === null) {
            this.display(hint);
            return true;
        }

        if (kind === 'alert') {
            // Behind the alerts already waiting, ahead of every tip.
            const firstTip = this.queue.findIndex((queued) => queued.kind === 'tip');
            this.queue.splice(firstTip === -1 ? this.queue.length : firstTip, 0, hint);
            if (this.current?.kind === 'tip') this.dismiss();
        } else {
            this.queue.push(hint);
        }

        while (this.queue.length > MAX_QUEUE) {
            const oldestTip = this.queue.findIndex((queued) => queued.kind === 'tip');
            const [dropped] = this.queue.splice(oldestTip === -1 ? 0 : oldestTip, 1);
            this.store(dropped, false);
        }
        return true;
    }

    /**
     * The problem an alert was about went away: it leaves the screen (into
     * the ?, as any hint), or quietly leaves the queue if it never showed.
     */
    public retract(id: string): void {
        if (this.current?.id === id) {
            this.dismiss();
            return;
        }
        this.queue = this.queue.filter((hint) => hint.id !== id);
    }

    /**
     * Puts the hint away in the ? help button, to show where hints live: the
     * toast folds onto its icon, the same one the help sheet lists it under,
     * then the icon flies into the ?, which takes it in (onStored).
     */
    public dismiss(): void {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        const hint = this.current;
        this.current = null;
        if (!hint || !this.el.classList.contains('visible')) {
            if (hint) this.store(hint, false);
            this.scheduleNext();
            return;
        }

        // Start from wherever the finger, or its own entrance, left it, so the
        // flight never jumps.
        const rect = this.el.getBoundingClientRect();
        const iconRect = this.iconEl.getBoundingClientRect();
        const style = getComputedStyle(this.el);
        const { m41: fromX, m42: fromY } = new DOMMatrixReadOnly(style.transform);
        const fromOpacity = Number(style.opacity);
        this.dragStartX = null;
        this.dragStartY = null;
        this.dragX = 0;
        this.dragY = 0;
        this.el.classList.remove('dragging', 'visible');

        const helpRect = this.getHelpRect?.() ?? null;
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!helpRect || helpRect.width < 1 || rect.width < 1 || reducedMotion) {
            this.resetInlineStyles();
            this.store(hint, false);
            this.scheduleNext();
            return;
        }

        // Everything turns around the icon's centre, and is relative to the
        // toast at rest.
        const iconSize = iconRect.width;
        const iconLeft = iconRect.left - rect.left;
        const iconTop = iconRect.top - rect.top;
        const originX = iconLeft + iconSize / 2;
        const originY = iconTop + iconSize / 2;
        const toX = helpRect.left + helpRect.width / 2 - (rect.left - fromX + originX);
        const toY = helpRect.top + helpRect.height / 2 - (rect.top - fromY + originY);

        const whole = `inset(-${String(SHADOW_ROOM_PX)}px round ${String(SHADOW_ROOM_PX)}px)`;
        const folded = 'inset(' + [
            iconTop,
            rect.width - iconLeft - iconSize,
            rect.height - iconTop - iconSize,
            iconLeft,
        ].map((edge) => `${edge.toFixed(1)}px`).join(' ') + ` round ${String(iconSize / 2)}px)`;

        this.el.classList.add('dismissing-to-help');
        this.resetInlineStyles();
        this.el.style.transformOrigin = `${String(originX)}px ${String(originY)}px`;
        this.cancelFlights();
        const timing: KeyframeAnimationOptions = { duration: DISMISS_ANIM_MS, fill: 'forwards' };
        this.flights = [
            this.el.animate(
                [
                    { clipPath: whole, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
                    { clipPath: folded, offset: FOLD_UNTIL },
                    { clipPath: folded },
                ],
                timing,
            ),
            this.el.animate(this.flightPath(fromX, fromY, toX, toY), timing),
            this.el.animate(
                [
                    { opacity: fromOpacity },
                    { opacity: 1, offset: FOLD_UNTIL },
                    { opacity: 1, offset: ARRIVE_AT - 0.08 },
                    { opacity: 0, offset: ARRIVE_AT + 0.04 },
                    { opacity: 0 },
                ],
                timing,
            ),
            ...[this.bodyEl, this.handleEl].map((part) => part.animate(
                [{ opacity: 1 }, { opacity: 0, offset: FOLD_UNTIL * 0.7 }, { opacity: 0 }],
                timing,
            )),
        ];

        this.landing = hint;
        if (this.arriveTimer !== null) clearTimeout(this.arriveTimer);
        this.arriveTimer = window.setTimeout(() => {
            this.arriveTimer = null;
            this.landing = null;
            this.store(hint, true);
        }, DISMISS_ANIM_MS * ARRIVE_AT);

        if (this.dismissTimer !== null) clearTimeout(this.dismissTimer);
        this.dismissTimer = window.setTimeout(() => {
            this.dismissTimer = null;
            this.el.classList.remove('dismissing-to-help');
            this.cancelFlights();
            this.resetInlineStyles();
            this.scheduleNext();
        }, DISMISS_ANIM_MS);
    }

    /**
     * Keyframes of the icon's way to the ?: still while the toast folds, then
     * up and across along a curve, slow at both ends, shrinking as it goes.
     */
    private flightPath(fromX: number, fromY: number, toX: number, toY: number): Keyframe[] {
        const steps = 12;
        // Bends the path: it climbs first, then glides to the ?.
        const bendX = fromX + (toX - fromX) * 0.3;
        const start = `translate(${String(fromX)}px, ${String(fromY)}px)`;
        const frames: Keyframe[] = [{ transform: `${start} scale(1)` }];
        for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const k = t * t * (3 - 2 * t);
            const x = (1 - k) ** 2 * fromX + 2 * (1 - k) * k * bendX + k ** 2 * toX;
            const y = (1 - k) ** 2 * fromY + 2 * (1 - k) * k * toY + k ** 2 * toY;
            const scale = 1 + (LANDED_SCALE - 1) * k;
            frames.push({
                transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${scale.toFixed(3)})`,
                offset: FOLD_UNTIL + (ARRIVE_AT - FOLD_UNTIL) * t,
            });
        }
        frames.push({ ...frames[frames.length - 1], offset: 1 });
        return frames;
    }

    /**
     * Immediate hide (e.g. when leaving the AR session or opening Help). The
     * hint on screen, the one flying and those waiting are not lost: they go
     * straight to the notifications.
     */
    public hide(): void {
        const pending = [this.landing, this.current, ...this.queue]
            .filter((hint): hint is QueuedHint => hint !== null);
        this.landing = null;
        this.current = null;
        this.queue = [];
        this.clearTimers();
        this.resetDrag();
        this.el.classList.remove('visible', 'dismissing-to-help', 'alert');
        for (const hint of pending) this.store(hint, false);
    }

    private display(hint: QueuedHint): void {
        this.current = hint;
        this.resetDrag();
        this.iconEl.className = `ar-hint-icon ${hint.kind}`;
        this.iconEl.replaceChildren(createHintIcon(hint.message.icon));
        this.titleEl.textContent = hint.message.title;
        this.textEl.textContent = hint.message.text;
        this.el.classList.toggle('alert', hint.kind === 'alert');
        this.el.setAttribute('role', hint.kind === 'alert' ? 'alert' : 'status');
        this.el.classList.add('visible');

        this.timer = window.setTimeout(() => {
            this.timer = null;
            this.dismiss();
        }, hint.durationMs);
    }

    private scheduleNext(): void {
        if (this.nextTimer !== null) clearTimeout(this.nextTimer);
        this.nextTimer = window.setTimeout(() => {
            this.nextTimer = null;
            this.showNext();
        }, QUEUE_GAP_MS);
    }

    /** The next waiting hint whose kind may still show; the others go to the notifications. */
    private showNext(): void {
        if (this.current || this.dismissTimer !== null) return;
        let next = this.queue.shift();
        while (next) {
            if (!this.isSuppressed(next.kind)) {
                this.display(next);
                return;
            }
            this.store(next, false);
            next = this.queue.shift();
        }
    }

    private store(hint: QueuedHint, landed: boolean): void {
        this.onStored?.({ id: hint.id, message: hint.message, kind: hint.kind, time: Date.now() }, landed);
    }

    private bindDismissGesture(): void {
        this.el.addEventListener('pointerdown', (e) => {
            if (!this.el.classList.contains('visible')) return;
            e.stopPropagation();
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
            if (shouldDismiss) {
                this.dismiss();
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
        if (this.arriveTimer !== null) {
            clearTimeout(this.arriveTimer);
            this.arriveTimer = null;
        }
        if (this.nextTimer !== null) {
            clearTimeout(this.nextTimer);
            this.nextTimer = null;
        }
        this.cancelFlights();
    }

    /** Ends the flight; its fill would otherwise keep the next hint folded or its text hidden. */
    private cancelFlights(): void {
        for (const flight of this.flights) flight.cancel();
        this.flights = [];
    }

    private resetDrag(): void {
        this.dragStartX = null;
        this.dragStartY = null;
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
                display: flex;
                align-items: center;
                gap: 12px;
                max-width: 380px;
                box-sizing: border-box;
                margin: 0 auto;
                padding: 12px 16px 16px 12px;
                border-radius: 18px;
                background: rgba(20, 20, 25, 0.8);
                border: 1px solid rgba(255, 255, 255, 0.2);
                color: rgba(255, 255, 255, 0.92);
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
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

            .ar-hint-toast.alert {
                border-color: rgba(255, 165, 0, 0.85);
            }

            /* Shared with the help sheet, which lists past hints under the same disc. */
            .ar-hint-icon {
                flex: 0 0 38px;
                width: 38px;
                height: 38px;
                border-radius: 50%;
                display: flex;
                align-items: center;
                justify-content: center;
                background: rgba(255, 255, 255, 0.14);
                color: #fff;
            }

            .ar-hint-icon.alert {
                background: #ffa500;
                color: #141418;
            }

            .ar-hint-icon svg {
                width: 55%;
                height: 55%;
            }

            .ar-hint-body {
                flex: 1;
                min-width: 0;
            }

            .ar-hint-title,
            .ar-hint-text {
                display: block;
            }

            .ar-hint-title {
                font-size: 14px;
                font-weight: 600;
                line-height: 1.3;
            }

            .ar-hint-text {
                margin-top: 2px;
                font-size: 13px;
                line-height: 1.35;
                color: rgba(255, 255, 255, 0.75);
                text-wrap: pretty;
            }

            .ar-hint-handle {
                display: block;
                position: absolute;
                left: 50%;
                bottom: 6px;
                width: 32px;
                height: 3px;
                margin-left: -16px;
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

import { createElement, Map as MapIcon, Maximize, Search } from 'lucide';
import type { IconNode } from 'lucide';

export type MinimapCorner = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';

/** One search hit, as listed under the search field. */
export interface MinimapSearchHit {
    label: string;
    detail: string;
}

export interface MinimapPanelCallbacks {
    /** A tap on the map, in CSS pixels. */
    onTap(x: number, y: number): void;
    /** A one-finger drag on the map, by CSS pixels. */
    onPan(dx: number, dy: number): void;
    /** A pinch or wheel on the map: > 1 zooms in. */
    onZoom(factor: number): void;
    /** The axis button: next view axis. */
    onNextAxis(): void;
    /** The global-view button. */
    onFitAll(): void;
    /** The search field changed; returns the hits to list. */
    onSearch(query: string): MinimapSearchHit[];
    /** A listed hit was chosen, by its index in the last onSearch result. */
    onSearchPick(index: number): void;
    /** The map was shown or hidden with its button. */
    onToggle(open: boolean): void;
    /** The map area moved or resized. */
    onLayout(): void;
}

/** A finger moving less than this is a tap, not a pan. */
const TAP_SLOP_PX = 8;
/** A press longer than this is not a tap. */
const TAP_MAX_MS = 500;
/** Wheel zoom per pixel of scroll. */
const WHEEL_ZOOM = 0.0015;

const ICON = (icon: IconNode): SVGElement => createElement(icon);

/**
 * MinimapPanel: the minimap's 2D chrome over the AR view.
 *
 * A corner panel (by default on the right, under Undo / Redo) holding a row
 * of buttons (show / hide, view axis, global view, search) and the map area.
 * The map itself is drawn by WebGL under its transparent area: this class
 * only reports where that area is and what the fingers do on it (tap, drag,
 * pinch, wheel). The root keeps the `ar-minimap` class, which the
 * GestureRecognizer treats as UI, and swallows XR selects.
 */
export class MinimapPanel {
    private root = document.createElement('div');
    private bar = document.createElement('div');
    private btnToggle = document.createElement('button');
    private btnAxis = document.createElement('button');
    private btnFit = document.createElement('button');
    private btnSearch = document.createElement('button');
    private view = document.createElement('div');
    private searchBox = document.createElement('div');
    private input = document.createElement('input');
    private results = document.createElement('ul');

    private readonly callbacks: MinimapPanelCallbacks;
    private open = true;
    private sessionActive = false;
    private rect = new DOMRect();
    private resizeObserver: ResizeObserver | null = null;
    private readonly onWindowResize = (): void => {
        this.refreshLayout();
    };

    private pointers = new Map<number, { x: number; y: number }>();
    private downTime = 0;
    private downX = 0;
    private downY = 0;
    private moved = false;
    private pinchDistance = 0;

    constructor(callbacks: MinimapPanelCallbacks, size: number, corner: MinimapCorner) {
        this.callbacks = callbacks;
        this.injectStyles();

        this.root.className = `ar-minimap open corner-${corner}`;
        this.root.style.setProperty('--ar-mm-size', `${String(size)}px`);

        this.bar.className = 'ar-mm-bar';
        this.setupButton(this.btnToggle, 'ar-mm-toggle', ICON(MapIcon), 'Hide minimap');
        this.setupButton(this.btnAxis, 'ar-mm-axis', null, 'Minimap view axis');
        this.setupButton(this.btnFit, 'ar-mm-fit', ICON(Maximize), 'Minimap: global view');
        this.setupButton(this.btnSearch, 'ar-mm-search-btn', ICON(Search), 'Find a part');
        this.btnToggle.setAttribute('aria-pressed', 'true');
        this.bar.append(this.btnSearch, this.btnFit, this.btnAxis, this.btnToggle);

        this.view.className = 'ar-mm-view';
        this.view.setAttribute('role', 'img');
        this.view.setAttribute('aria-label', 'Minimap');

        this.searchBox.className = 'ar-mm-searchbox';
        this.input.type = 'search';
        this.input.placeholder = 'Part name or #id';
        this.input.setAttribute('aria-label', 'Find a part by name or id');
        this.input.autocomplete = 'off';
        this.results.className = 'ar-mm-results';
        this.searchBox.append(this.input, this.results);

        this.root.append(this.bar, this.view, this.searchBox);
    }

    public attach(parent: HTMLElement): void {
        parent.appendChild(this.root);

        this.btnToggle.addEventListener('pointerdown', (event) => {
            event.stopPropagation();
            this.setOpen(!this.open);
            this.callbacks.onToggle(this.open);
        });
        this.btnAxis.addEventListener('pointerdown', (event) => {
            event.stopPropagation();
            this.callbacks.onNextAxis();
        });
        this.btnFit.addEventListener('pointerdown', (event) => {
            event.stopPropagation();
            this.callbacks.onFitAll();
        });
        this.btnSearch.addEventListener('pointerdown', (event) => {
            event.stopPropagation();
            // Focusing during pointerdown would lose the focus to the default action.
            event.preventDefault();
            this.toggleSearch();
        });

        this.input.addEventListener('input', () => {
            this.showResults(this.callbacks.onSearch(this.input.value));
        });
        // Typed letters must not reach the app's keyboard shortcuts.
        this.input.addEventListener('keydown', (event) => {
            event.stopPropagation();
            if (event.key === 'Enter' && this.results.querySelector('.ar-mm-hit')) {
                this.pick(0);
            } else if (event.key === 'Escape') {
                this.toggleSearch(false);
            }
        });

        this.view.addEventListener('pointerdown', (event) => this.onPointerDown(event));
        this.view.addEventListener('pointermove', (event) => this.onPointerMove(event));
        this.view.addEventListener('pointerup', (event) => this.onPointerUp(event));
        this.view.addEventListener('pointercancel', (event) => this.onPointerUp(event));
        this.view.addEventListener('wheel', (event) => {
            event.preventDefault();
            this.callbacks.onZoom(Math.exp(-event.deltaY * WHEEL_ZOOM));
        }, { passive: false });

        this.root.addEventListener('beforexrselect', (event) => event.preventDefault());

        window.addEventListener('resize', this.onWindowResize);
        this.resizeObserver = new ResizeObserver(() => this.refreshLayout());
        this.resizeObserver.observe(this.view);
        this.refreshLayout();
    }

    /** The map area, in CSS pixels (cached; refreshed on layout changes). */
    public get viewRect(): DOMRect {
        return this.rect;
    }

    /** Whether the map area is on screen: in session, and not hidden with its button. */
    public get isShown(): boolean {
        return this.sessionActive && this.open;
    }

    /** Shown during the AR session only, as the rest of the in-app UI. */
    public setSessionActive(active: boolean): void {
        this.sessionActive = active;
        this.root.classList.toggle('visible', active);
        if (!active) this.toggleSearch(false);
        this.refreshLayout();
    }

    public setOpen(open: boolean): void {
        this.open = open;
        this.root.classList.toggle('open', open);
        this.btnToggle.setAttribute('aria-pressed', String(open));
        this.btnToggle.setAttribute('aria-label', open ? 'Hide minimap' : 'Show minimap');
        if (!open) this.toggleSearch(false);
        this.refreshLayout();
    }

    public setAxisLabel(axis: string): void {
        this.btnAxis.textContent = axis;
    }

    public dispose(): void {
        window.removeEventListener('resize', this.onWindowResize);
        this.resizeObserver?.disconnect();
        this.resizeObserver = null;
        this.root.remove();
    }

    // -------------------------------------------------------------------------
    // Map gestures: tap, one-finger pan, two-finger pinch
    // -------------------------------------------------------------------------

    private onPointerDown(event: PointerEvent): void {
        event.preventDefault();
        event.stopPropagation();
        this.view.setPointerCapture(event.pointerId);
        this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

        if (this.pointers.size === 1) {
            this.downTime = performance.now();
            this.downX = event.clientX;
            this.downY = event.clientY;
            this.moved = false;
        } else if (this.pointers.size === 2) {
            // A second finger: never a tap any more, until every finger lifts.
            this.moved = true;
            this.pinchDistance = this.pairDistance();
        }
    }

    private onPointerMove(event: PointerEvent): void {
        const previous = this.pointers.get(event.pointerId);
        if (!previous) return;
        event.stopPropagation();
        this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

        if (this.pointers.size === 1) {
            if (!this.moved && Math.hypot(event.clientX - this.downX, event.clientY - this.downY) > TAP_SLOP_PX) {
                this.moved = true;
            }
            if (this.moved) this.callbacks.onPan(event.clientX - previous.x, event.clientY - previous.y);
        } else if (this.pointers.size === 2) {
            const distance = this.pairDistance();
            if (this.pinchDistance > 0 && distance > 0) this.callbacks.onZoom(distance / this.pinchDistance);
            this.pinchDistance = distance;
        }
    }

    private onPointerUp(event: PointerEvent): void {
        if (!this.pointers.delete(event.pointerId)) return;
        event.stopPropagation();

        const isTap = event.type === 'pointerup' && this.pointers.size === 0 && !this.moved &&
            performance.now() - this.downTime < TAP_MAX_MS;
        if (isTap) this.callbacks.onTap(event.clientX, event.clientY);
        if (this.pointers.size < 2) this.pinchDistance = 0;
    }

    private pairDistance(): number {
        const [a, b] = [...this.pointers.values()];
        return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
    }

    // -------------------------------------------------------------------------
    // Search
    // -------------------------------------------------------------------------

    private toggleSearch(show = !this.root.classList.contains('searching')): void {
        this.root.classList.toggle('searching', show);
        this.btnSearch.setAttribute('aria-expanded', String(show));
        if (show) {
            this.input.focus();
            this.showResults(this.callbacks.onSearch(this.input.value));
        } else {
            this.input.blur();
        }
    }

    private showResults(hits: MinimapSearchHit[]): void {
        this.results.replaceChildren();
        if (hits.length === 0) {
            if (this.input.value.trim() !== '') {
                const empty = document.createElement('li');
                empty.className = 'ar-mm-empty';
                empty.textContent = 'No match';
                this.results.appendChild(empty);
            }
            return;
        }

        hits.forEach((hit, index) => {
            const item = document.createElement('li');
            const button = document.createElement('button');
            button.className = 'ar-mm-hit';
            const label = document.createElement('span');
            label.className = 'ar-mm-hit-label';
            label.textContent = hit.label;
            const detail = document.createElement('span');
            detail.className = 'ar-mm-hit-detail';
            detail.textContent = hit.detail;
            button.append(label, detail);
            button.addEventListener('pointerdown', (event) => {
                event.stopPropagation();
                event.preventDefault();
                this.pick(index);
            });
            item.appendChild(button);
            this.results.appendChild(item);
        });
    }

    private pick(index: number): void {
        this.toggleSearch(false);
        this.callbacks.onSearchPick(index);
    }

    // -------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------

    private setupButton(button: HTMLButtonElement, className: string, icon: SVGElement | null, label: string): void {
        button.className = `ar-mm-btn ${className}`;
        button.type = 'button';
        button.setAttribute('aria-label', label);
        if (icon) button.appendChild(icon);
    }

    private refreshLayout(): void {
        this.rect = this.view.getBoundingClientRect();
        this.callbacks.onLayout();
    }

    private injectStyles(): void {
        const styleId = 'ar-minimap-styles';
        if (document.getElementById(styleId)) return;

        const style = document.createElement('style');
        style.id = styleId;
        style.textContent = `
            .ar-minimap {
                --ar-mm-size: 160px;
                position: absolute;
                display: none;
                flex-direction: column;
                align-items: flex-end;
                gap: 8px;
                width: var(--ar-mm-size);
                z-index: 950;
                pointer-events: none;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            }

            .ar-minimap.visible { display: flex; }

            /* Top right sits under Undo / Redo (42 px buttons). */
            .ar-minimap.corner-top-right {
                top: calc(max(20px, env(safe-area-inset-top, 20px)) + 54px);
                right: max(20px, env(safe-area-inset-right, 20px));
            }
            .ar-minimap.corner-top-left {
                top: calc(max(20px, env(safe-area-inset-top, 20px)) + 54px);
                left: max(20px, env(safe-area-inset-left, 20px));
                align-items: flex-start;
            }
            .ar-minimap.corner-bottom-right {
                bottom: max(24px, env(safe-area-inset-bottom, 24px));
                right: max(20px, env(safe-area-inset-right, 20px));
                flex-direction: column-reverse;
            }
            .ar-minimap.corner-bottom-left {
                bottom: max(24px, env(safe-area-inset-bottom, 24px));
                left: max(20px, env(safe-area-inset-left, 20px));
                flex-direction: column-reverse;
                align-items: flex-start;
            }

            .ar-mm-bar {
                display: flex;
                gap: 6px;
                pointer-events: auto;
            }

            .ar-mm-btn {
                min-width: 34px;
                height: 34px;
                padding: 0 8px;
                border-radius: 17px;
                border: 1px solid rgba(255, 255, 255, 0.25);
                background: rgba(20, 20, 25, 0.75);
                backdrop-filter: blur(10px);
                -webkit-backdrop-filter: blur(10px);
                color: #fff;
                font-family: inherit;
                font-size: 12px;
                font-weight: 600;
                display: flex;
                align-items: center;
                justify-content: center;
                cursor: pointer;
                outline: none;
            }

            .ar-mm-btn svg { width: 18px; height: 18px; }

            .ar-mm-toggle[aria-pressed="true"] {
                border-color: #ffa500;
                color: #ffa500;
            }

            .ar-minimap:not(.open) .ar-mm-axis,
            .ar-minimap:not(.open) .ar-mm-fit,
            .ar-minimap:not(.open) .ar-mm-search-btn,
            .ar-minimap:not(.open) .ar-mm-view { display: none; }

            /* Transparent: the map is drawn by WebGL right under this area. */
            .ar-mm-view {
                width: var(--ar-mm-size);
                height: var(--ar-mm-size);
                box-sizing: border-box;
                border-radius: 12px;
                border: 1px solid rgba(255, 255, 255, 0.35);
                box-shadow: 0 4px 20px 0 rgba(0, 0, 0, 0.3);
                pointer-events: auto;
                touch-action: none;
            }

            .ar-mm-searchbox {
                display: none;
                flex-direction: column;
                gap: 4px;
                width: max(var(--ar-mm-size), 200px);
                pointer-events: auto;
            }

            .ar-minimap.searching .ar-mm-searchbox { display: flex; }

            .ar-mm-searchbox input {
                box-sizing: border-box;
                width: 100%;
                height: 36px;
                padding: 0 12px;
                border-radius: 10px;
                border: 1px solid rgba(255, 255, 255, 0.35);
                background: rgba(15, 15, 20, 0.85);
                color: #fff;
                font: inherit;
                font-size: 14px;
                outline: none;
            }

            .ar-mm-results {
                list-style: none;
                margin: 0;
                padding: 0;
                max-height: 220px;
                overflow-y: auto;
                border-radius: 10px;
                background: rgba(15, 15, 20, 0.85);
            }

            .ar-mm-results:empty { display: none; }

            .ar-mm-hit {
                width: 100%;
                display: flex;
                justify-content: space-between;
                gap: 8px;
                padding: 9px 12px;
                border: none;
                background: none;
                color: #fff;
                font: inherit;
                font-size: 13px;
                text-align: left;
                cursor: pointer;
            }

            .ar-mm-hit-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
            .ar-mm-hit-detail { color: rgba(255, 255, 255, 0.55); white-space: nowrap; }

            .ar-mm-empty {
                padding: 9px 12px;
                color: rgba(255, 255, 255, 0.55);
                font-size: 13px;
            }
        `;
        document.head.appendChild(style);
    }
}

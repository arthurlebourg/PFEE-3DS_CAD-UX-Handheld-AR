import type { InteractionMode, PinchState } from './interactionMode.js';
import type { ViewController } from '../scene/viewController.js';

interface SectionModeDeps {
    view: ViewController;
    /** Shows the plane and starts cutting. */
    onEnter(): void;
    /** Removes the cut. */
    onExit(): void;
    /** One-finger drag: vertical travel since it started, in CSS pixels (negative = up). */
    beginMove(): void;
    movePlane(dy: number): void;
    /** Two fingers: turn the plane by a yaw and a tilt (radians) since the gesture started. */
    beginTurn(): void;
    turnPlane(twist: number, tilt: number): void;
}

/**
 * SectionMode: a plane cuts through the models, entered with the Section
 * button and left with Done (the cut goes away).
 *
 * One finger pushes the plane along its normal. Two fingers turn it like the
 * scene elsewhere: twist around the vertical, slide up or down to tilt. The
 * pinch still zooms the scene.
 */
export class SectionMode implements InteractionMode {
    public readonly name = 'section';

    private readonly deps: SectionModeDeps;
    private startY = 0;

    constructor(deps: SectionModeDeps) {
        this.deps = deps;
    }

    public enter(): void {
        this.deps.onEnter();
    }

    public exit(): void {
        this.deps.onExit();
    }

    public onDragStart(_x: number, y: number): boolean {
        this.startY = y;
        this.deps.beginMove();
        return true;
    }

    public onDragMove(_x: number, y: number): void {
        this.deps.movePlane(y - this.startY);
    }

    public onPinchStart(): void {
        this.deps.view.onPinchStart();
        this.deps.beginTurn();
    }

    public onPinchMove(pinch: PinchState): void {
        // Twist and tilt turn the plane, not the scene; the zoom stays the scene's.
        this.deps.view.onPinchMove({ ...pinch, twist: 0, tilt: 0 });
        this.deps.turnPlane(pinch.twist, pinch.tilt);
    }

    public onPinchEnd(): void {
        this.deps.view.onPinchEnd();
    }
}

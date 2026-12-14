import type { HintIconName } from './hintIcon.js';

/** What a hint says: the subject at a glance, then what to do, in one short line. */
export interface HintMessage {
    icon: HintIconName;
    title: string;
    text: string;
}

/** Every contextual tip, by id (alerts: ALERTS in help/helpMonitor.ts). */
export const TIPS = {
    'model-armed': {
        icon: 'box',
        title: 'Place the model',
        text: 'Aim at a flat surface, then tap the screen.',
    },
    'view-gestures': {
        icon: 'view',
        title: 'Adjust the view',
        text: 'With two fingers: pinch to resize, twist to rotate, drag up or down to tilt.',
    },
    'measure-complete': {
        icon: 'ruler',
        title: 'Measure done',
        text: 'Tap "Done" to go back, or + to start a new ruler.',
    },
    'after-place': {
        icon: 'tap',
        title: 'Model placed',
        text: 'Tap a part to select it, or drag the model to move it.',
    },
    'place-no-surface': {
        icon: 'surface',
        title: 'No surface here',
        text: 'Aim at a detected flat surface, then tap again.',
    },
    'selection-hide': {
        icon: 'hide',
        title: 'See inside',
        text: 'Double-tap a part to hide it temporarily.',
    },
    'selection-drag-trap': {
        icon: 'explode',
        title: 'Separate or move',
        text: 'Hold ½ s, then drag up to separate parts. To move the model, tap empty space first.',
    },
    'measure-hint': {
        icon: 'ruler',
        title: 'Measure',
        text: 'Aim the crosshair at a part or a surface and tap + for each end.',
    },
    'measure-tap-trap': {
        icon: 'plus',
        title: 'Use the + button',
        text: 'Aim the crosshair, then tap + in the toolbar for each end.',
    },
    'undo-delete': {
        icon: 'undo',
        title: 'Model deleted',
        text: 'Tap the top-right arrow to undo.',
    },
    'selection-tools': {
        icon: 'select',
        title: 'Expand or separate',
        text: 'Drag the left rail to expand the selection, or hold ½ s and drag up to separate parts.',
    },
    'selection-explode': {
        icon: 'explode',
        title: 'Separate the parts',
        text: 'Hold ½ s, then drag up to separate, down to reassemble.',
    },
    'undo-hide': {
        icon: 'show',
        title: 'Part hidden',
        text: 'Tap "Show all" to reveal all hidden parts, or the top-right arrow to undo.',
    },
    'undo-reset': {
        icon: 'undo',
        title: 'Scene reset',
        text: 'Tap the top-right arrow to undo.',
    },
} satisfies Record<string, HintMessage>;

import {
    ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Box, CameraOff, createElement, Eye, EyeOff, Footprints,
    Hourglass, Layers, Move3d, Plus, Pointer, Rotate3d, Ruler, ScanSearch, Undo, UnfoldVertical, Vibrate,
} from 'lucide';

/** The toolbar's icon family; a hint about a button wears that button's icon. */
const ICONS = {
    'arrow-down': ArrowDown,
    'arrow-left': ArrowLeft,
    'arrow-right': ArrowRight,
    'arrow-up': ArrowUp,
    'turn-around': Rotate3d,
    box: Box,
    'camera-off': CameraOff,
    distance: Footprints,
    explode: UnfoldVertical,
    hide: EyeOff,
    loading: Hourglass,
    plus: Plus,
    ruler: Ruler,
    select: Layers,
    shake: Vibrate,
    show: Eye,
    surface: ScanSearch,
    tap: Pointer,
    undo: Undo,
    view: Move3d,
};

export type HintIconName = keyof typeof ICONS;

export function createHintIcon(name: HintIconName): SVGElement {
    return createElement(ICONS[name], { 'aria-hidden': 'true' });
}

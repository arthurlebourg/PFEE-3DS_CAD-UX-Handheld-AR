import type { HintMessage } from './hintMessages.js';

/** A contextual tip, or an alert about something going wrong (tracking, placement…). */
export type HintKind = 'tip' | 'alert';

export interface StoredHint {
    id: string;
    message: HintMessage;
    kind: HintKind;
    /** When it was last shown (or set aside unshown), ms since the epoch. */
    time: number;
    read: boolean;
}

/** Most notifications kept: older ones drop off. */
const MAX_ENTRIES = 20;

/**
 * HintInbox: the session's hints and alerts, newest first, kept as
 * notifications behind the ? button once they leave the screen.
 *
 * A hint shown again moves back to the top instead of repeating. Session
 * only: what must survive a session is how often each hint was shown, which
 * the HintToast persists.
 */
export class HintInbox {
    private items: StoredHint[] = [];
    private readonly onChange: (unread: number) => void;

    constructor(onChange: (unread: number) => void) {
        this.onChange = onChange;
    }

    /** Newest first. */
    public get entries(): readonly StoredHint[] {
        return this.items;
    }

    public get unreadCount(): number {
        return this.items.reduce((count, item) => count + (item.read ? 0 : 1), 0);
    }

    public add(hint: Omit<StoredHint, 'read'>, read = false): void {
        this.items = [
            { ...hint, read },
            ...this.items.filter((item) => item.id !== hint.id),
        ].slice(0, MAX_ENTRIES);
        this.onChange(this.unreadCount);
    }

    /** The help panel was opened: everything in it has been seen. */
    public markAllRead(): void {
        if (this.items.every((item) => item.read)) return;
        for (const item of this.items) item.read = true;
        this.onChange(0);
    }
}

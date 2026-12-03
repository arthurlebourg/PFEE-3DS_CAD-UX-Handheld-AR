/**
 * StartScreen: replaces the plain black background before AR starts.
 *
 * Shows the device camera feed in greyscale with a centered "Start AR" button.
 * The desaturation signals that the AR experience hasn't begun yet.
 * The camera stream is stopped as soon as the XR session starts.
 */
export class StartScreen {
    private root: HTMLDivElement;
    private video: HTMLVideoElement;
    private stream: MediaStream | null = null;

    constructor() {
        this.root = document.createElement('div');
        this.root.id = 'start-screen';

        this.video = document.createElement('video');
        this.video.autoplay = true;
        this.video.playsInline = true;
        this.video.muted = true;
        this.video.setAttribute('aria-hidden', 'true');

        this.root.appendChild(this.video);
        this.injectStyles();
    }

    /** Mounts the screen into <body> and starts the camera preview. */
    public async attach(): Promise<void> {
        document.body.appendChild(this.root);
        try {
            this.stream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: 'environment' },
                audio: false,
            });
            this.video.srcObject = this.stream;
        } catch {
            // Camera denied or unavailable — greyscale overlay still shows.
        }
    }

    /**
     * Moves the Three.js ARButton inside the start screen so it sits above
     * the camera preview. Call this after ARButton.createButton().
     */
    public adoptARButton(btn: HTMLElement): void {
        btn.classList.add('start-screen-ar-btn');
        this.root.appendChild(btn);
    }

    /** Hides the screen and releases the camera stream. */
    public dismiss(): void {
        this.root.style.opacity = '0';
        setTimeout(() => {
            this.root.remove();
        }, 400);
        this.stream?.getTracks().forEach((t) => t.stop());
        this.stream = null;
    }

    private injectStyles(): void {
        const id = 'start-screen-styles';
        if (document.getElementById(id)) return;
        const style = document.createElement('style');
        style.id = id;
        style.textContent = `
            #start-screen {
                position: fixed;
                inset: 0;
                z-index: 9999;
                background: #000;
                display: flex;
                align-items: center;
                justify-content: center;
                transition: opacity 0.4s ease;
            }

            #start-screen video {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                object-fit: cover;
                filter: grayscale(1) brightness(0.75);
            }

            /* Vignette to darken edges and make the button pop */
            #start-screen::after {
                content: '';
                position: absolute;
                inset: 0;
                background: radial-gradient(ellipse at center, transparent 30%, rgba(0,0,0,0.7) 100%);
                pointer-events: none;
            }

            /* Override Three.js ARButton styles */
            .start-screen-ar-btn {
                position: relative !important;
                z-index: 1 !important;
                top: unset !important;
                left: unset !important;
                transform: unset !important;
                /* keep the original Three.js look but center it */
                margin: 0 auto;
            }
        `;
        document.head.appendChild(style);
    }
}

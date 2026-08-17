import Meyda from 'meyda';
import OnsetDetector from './OnsetDetector.js';

/**
 * SmartAudioAnalyser — Meyda-powered audio analysis and beat detection.
 *
 * Replaces the old two-envelope AudioAnalyser with a spectral-flux approach
 * that is robust across all genres and dynamic ranges. Uses Meyda to extract
 * per-frame audio features (spectralFlux, amplitudeSpectrum, rms) and passes
 * them to OnsetDetector, which runs the onset logic.
 *
 * Public API is identical to the old AudioAnalyser so Engine.js requires
 * only a two-line import change.
 *
 * Architecture:
 *   Meyda callback (every ~11ms on audio thread schedule)
 *     → stores latest features in this._latestFeatures
 *   Engine.tick() calls this.update(dt)
 *     → reads this._latestFeatures
 *     → passes to OnsetDetector.update()
 *     → calls BehaviourEngine trigger methods with the result
 *
 * This decoupling means Meyda's callback schedule never fights the render loop.
 */
export default class SmartAudioAnalyser {
    /**
     * @param {import('../simulation/behaviour/BehaviourEngine.js').default} behaviourEngine
     */
    constructor(behaviourEngine) {
        this.behaviourEngine = behaviourEngine;
        this.isInitialized   = false;

        // Meyda configuration
        this._bufferSize = 512;       // ~11ms latency at 44.1kHz — ideal for real-time visuals
        this._meydaAnalyser = null;

        // The latest Meyda features — written by the Meyda callback, read by update()
        this._latestFeatures = null;

        // OnsetDetector — created after we know the sampleRate from AudioContext
        this._onsetDetector = null;

        // Ambient energy smoother (low-pass) — same concept as before but now driven by RMS
        this._ambientEnergy = 0;

        // Debug frame counter
        this._frameCount = 0;

        // Silence detection
        this._silenceTimer = 0;
    }

    // ── Initialization ─────────────────────────────────────────────────────────

    /**
     * Must be called from a user interaction event (e.g. click).
     * API identical to old AudioAnalyser.init().
     * @param {string} audioUrl
     */
    async init(audioUrl) {
        if (this.isInitialized) return;

        const resolvedUrl = new URL(audioUrl, window.location.href).href;
        console.log('[SmartAudio] Initializing with URL:', resolvedUrl);

        const AudioContext = window.AudioContext || window.webkitAudioContext;
        this.context = new AudioContext();

        if (this.context.state === 'suspended') {
            await this.context.resume();
        }

        // ── Audio element ──────────────────────────────────────────────────────
        this.audioElement = new Audio();
        this.audioElement.crossOrigin = 'anonymous';
        this.audioElement.src = resolvedUrl;
        this.audioElement.loop = true;

        this.audioElement.addEventListener('canplaythrough', () => {
            console.log('[SmartAudio] canplaythrough — audio buffered.');
        });
        this.audioElement.addEventListener('error', (e) => {
            console.error('[SmartAudio] Audio load error:', e);
        });

        // ── Audio graph ────────────────────────────────────────────────────────
        this.source = this.context.createMediaElementSource(this.audioElement);
        this.source.connect(this.context.destination);

        // ── OnsetDetector ──────────────────────────────────────────────────────
        this._onsetDetector = new OnsetDetector(this.context.sampleRate, this._bufferSize);

        // ── Meyda Analyser ─────────────────────────────────────────────────────
        // Features requested each frame. Keep this list minimal for performance.
        //   amplitudeSpectrum — raw magnitudes; OnsetDetector computes per-band flux from this
        //   rms               — overall loudness; drives ambient energy (fluid "breathing")
        //   energy            — used for silence detection
        this._meydaAnalyser = Meyda.createMeydaAnalyzer({
            audioContext: this.context,
            source: this.source,
            bufferSize: this._bufferSize,
            featureExtractors: ['amplitudeSpectrum', 'rms', 'energy'],
            callback: (features) => {
                // This fires on Meyda's own schedule (~11ms).
                // We only store the result — actual onset logic runs in update().
                this._latestFeatures = features;
            }
        });

        this._meydaAnalyser.start();

        // ── Start playback ─────────────────────────────────────────────────────
        try {
            await this.audioElement.play();
            console.log('[SmartAudio] Playback started. SampleRate:', this.context.sampleRate);
        } catch (err) {
            console.error('[SmartAudio] play() failed, retrying after context resume:', err);
            await this.context.resume();
            await this.audioElement.play();
        }

        this.isInitialized = true;
        console.log('[SmartAudio] Initialized. BufferSize:', this._bufferSize,
                    '→ ~', ((this._bufferSize / this.context.sampleRate) * 1000).toFixed(1), 'ms per Meyda frame');
    }

    // ── Per-frame Update ───────────────────────────────────────────────────────

    /**
     * Called every Engine.tick(). Consumes the latest Meyda features and
     * forwards onset results to the BehaviourEngine.
     *
     * API identical to old AudioAnalyser.update(dt).
     * @param {number} dt  Delta time in seconds
     */
    update(dt) {
        if (!this.isInitialized || !this._latestFeatures) return;

        const features = this._latestFeatures;
        this._frameCount++;

        // ── 1. Run onset detection ─────────────────────────────────────────────
        const onset = this._onsetDetector.update(features, dt);

        // ── 2. Forward onsets to BehaviourEngine ──────────────────────────────
        if (onset.bass)   this.behaviourEngine.triggerBass(onset.strength.bass);
        if (onset.mid)    this.behaviourEngine.triggerMid(onset.strength.mid);
        if (onset.treble) this.behaviourEngine.triggerTreble(onset.strength.treble);

        // ── 3. Ambient energy — smooth RMS to drive fluid breathing ───────────
        // Meyda's RMS is already a clean per-frame value; we apply a gentle
        // low-pass to prevent per-frame jitter from reaching the visual layer.
        const smoothing = 0.88;
        this._ambientEnergy = this._ambientEnergy * smoothing + onset.ambientRms * (1 - smoothing);
        this.behaviourEngine.setAmbientEnergy(this._ambientEnergy);

        // ── 4. Silence detection ───────────────────────────────────────────────
        const energy = features.energy ?? 0;
        if (energy < 0.001) {
            this._silenceTimer += dt;
            if (this._silenceTimer > 2.0) {
                this.behaviourEngine.triggerSilence();
                this._silenceTimer = 1.0; // re-trigger at ~1 Hz during sustained silence
            }
        } else {
            this._silenceTimer = 0;
        }

        // ── 5. Periodic debug log ──────────────────────────────────────────────
        if (this._frameCount % 120 === 0 && this._onsetDetector) {
            const dbg = this._onsetDetector.getDebugInfo();
            console.log(
                `[SmartAudio] bass flux=${dbg.bass.latestFlux.toFixed(4)} thr=${dbg.bass.threshold.toFixed(4)}` +
                ` | mid flux=${dbg.mid.latestFlux.toFixed(4)} thr=${dbg.mid.threshold.toFixed(4)}` +
                ` | treble flux=${dbg.treble.latestFlux.toFixed(4)} thr=${dbg.treble.threshold.toFixed(4)}` +
                ` | rms=${onset.ambientRms.toFixed(4)}`
            );
        }
    }

    // ── Debug / Inspection ─────────────────────────────────────────────────────

    /**
     * Expose current analysis state for the SimulationDebugger.
     * Mirrors the old AudioAnalyser.getDebugInfo() shape where possible.
     */
    getDebugInfo() {
        const onset = this._onsetDetector?.getDebugInfo() ?? {};
        return {
            bass:   { energy: this._latestFeatures?.energy ?? 0, ...onset.bass },
            mid:    { energy: this._latestFeatures?.energy ?? 0, ...onset.mid },
            treble: { energy: this._latestFeatures?.energy ?? 0, ...onset.treble },
            rms:    this._latestFeatures?.rms ?? 0,
            ambientEnergy: this._ambientEnergy
        };
    }
}

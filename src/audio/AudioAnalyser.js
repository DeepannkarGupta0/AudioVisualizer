/**
 * AudioAnalyser — Real-time Web Audio API frequency analysis and beat detection.
 *
 * Uses a two-envelope onset detection system:
 *   - fastEnvelope: tracks instantaneous energy closely (attack ~0.6)
 *   - slowEnvelope: tracks the long-term energy average (attack ~0.97)
 *   A beat fires when fastEnvelope > slowEnvelope * onsetRatio.
 *   This reliably fires on genuine beats regardless of volume or song dynamics.
 */
export default class AudioAnalyser {
    /**
     * @param {import('../simulation/behaviour/BehaviourEngine.js').default} behaviourEngine
     */
    constructor(behaviourEngine) {
        this.behaviourEngine = behaviourEngine;
        this.isInitialized   = false;

        // FFT Configuration
        this.fftSize = 2048;
        this.smoothingTimeConstant = 0.75;

        // Smoothed ambient energy (low‑pass filter) that drives liquid breathing
        this._ambientEnergy = 0;
        this._frameCount   = 0;

        // ── Two-Envelope Beat Detection State ───────────────────────────────
        // Each band has a fast + slow envelope instead of a single one.
        // fast: tracks transient peaks quickly
        // slow: tracks the ambient loudness baseline
        // Onset fires when fast > slow * onsetRatio AND fast > noiseFloor
        this.bands = {
            bass: {
                min: 1, max: 12,
                energy: 0,
                fastEnv: 0, slowEnv: 0,
                fastAttack:  0.55,  // how quickly fastEnv tracks up
                fastRelease: 0.92,
                slowAttack:  0.97,  // how slowly slowEnv follows
                slowRelease: 0.998,
                onsetRatio:  1.12,   // decreased to trigger more easily (was 1.2)
                noiseFloor:  0.008, // absolute minimum energy to count as a beat (was 0.015)
                cooldown: 0,
                cooldownTime: 0.2  // minimum seconds between bass beats (was 0.35)
            },
            mid: {
                min: 12, max: 95,
                energy: 0,
                fastEnv: 0, slowEnv: 0,
                fastAttack:  0.50,
                fastRelease: 0.90,
                slowAttack:  0.97,
                slowRelease: 0.998,
                onsetRatio:  1.08,   // was 1.15
                noiseFloor:  0.004,  // was 0.008
                cooldown: 0,
                cooldownTime: 0.1    // was 0.18
            },
            treble: {
                min: 95, max: 450,
                energy: 0,
                fastEnv: 0, slowEnv: 0,
                fastAttack:  0.45,
                fastRelease: 0.88,
                slowAttack:  0.96,
                slowRelease: 0.998,
                onsetRatio:  1.05,   // was 1.12
                noiseFloor:  0.002,  // was 0.005
                cooldown: 0,
                cooldownTime: 0.05   // was 0.09
            }
        };

        this.silenceTimer  = 0;
        this._frameCount   = 0;
    }

    /**
     * Must be called from a user interaction event (e.g. click).
     * @param {string} audioUrl
     */
    async init(audioUrl) {
        if (this.isInitialized) return;

        const resolvedUrl = new URL(audioUrl, window.location.href).href;
        console.log('[AudioAnalyser] Initializing with URL:', resolvedUrl);

        const AudioContext = window.AudioContext || window.webkitAudioContext;
        this.context = new AudioContext();

        // Resume context immediately (handles Chrome's autoplay policy)
        if (this.context.state === 'suspended') {
            await this.context.resume();
        }

        this.audioElement = new Audio();
        this.audioElement.crossOrigin = 'anonymous';
        this.audioElement.src = resolvedUrl;
        this.audioElement.loop = true;

        this.audioElement.addEventListener('canplaythrough', () => {
            console.log('[AudioAnalyser] canplaythrough — audio buffered.');
        });
        this.audioElement.addEventListener('error', (e) => {
            console.error('[AudioAnalyser] Audio load error:', e);
        });

        // Build the audio graph
        this.source = this.context.createMediaElementSource(this.audioElement);
        this.analyser = this.context.createAnalyser();
        this.analyser.fftSize = this.fftSize;
        this.analyser.smoothingTimeConstant = this.smoothingTimeConstant;
        this.source.connect(this.analyser);
        this.analyser.connect(this.context.destination);

        this.dataArray = new Uint8Array(this.analyser.frequencyBinCount);

        try {
            await this.audioElement.play();
            console.log('[AudioAnalyser] Playback started.');
        } catch (err) {
            console.error('[AudioAnalyser] play() failed, attempting context resume:', err);
            await this.context.resume();
            await this.audioElement.play();
        }

        this.isInitialized = true;
        console.log('[AudioAnalyser] Initialized and playing. FFT bins:', this.analyser.frequencyBinCount);
    }



    /**
     * Tick the audio analysis and trigger the behaviour engine.
     * Called every frame by Engine.tick().
     * @param {number} dt Delta time in seconds
     */
    update(dt) {
        if (!this.isInitialized) return;

        this.analyser.getByteFrequencyData(this.dataArray);

        let totalEnergy = 0;
        this._frameCount++;

        for (const [name, band] of Object.entries(this.bands)) {
            // ── 1. Compute raw normalised energy for this frequency band ──────
            let sum = 0;
            const binCount = band.max - band.min;
            for (let i = band.min; i < band.max; i++) {
                sum += this.dataArray[i];
            }
            // Normalize 0–255 → 0–1, then square to emphasize peaks
            const rawEnergy = (sum / binCount) / 255.0;
            band.energy = rawEnergy * rawEnergy;
            totalEnergy += band.energy;

            // ── 2. Two-envelope update ───────────────────────────────────────
            // fast envelope: rises quickly, falls slowly → tracks transients
            if (band.energy > band.fastEnv) {
                band.fastEnv = band.fastEnv * band.fastAttack + band.energy * (1 - band.fastAttack);
            } else {
                band.fastEnv = band.fastEnv * band.fastRelease + band.energy * (1 - band.fastRelease);
            }

            // slow envelope: rises very slowly → tracks the ambient loudness floor
            if (band.energy > band.slowEnv) {
                band.slowEnv = band.slowEnv * band.slowAttack + band.energy * (1 - band.slowAttack);
            } else {
                band.slowEnv = band.slowEnv * band.slowRelease + band.energy * (1 - band.slowRelease);
            }

            // ── 3. Onset detection ───────────────────────────────────────────
            // A beat is when: current energy is a sudden spike above the slow ambient baseline
            // AND the energy is above an absolute noise floor (not just silence)
            if (band.cooldown > 0) band.cooldown -= dt;

            const dynamicThreshold = band.slowEnv * band.onsetRatio;
            const isBeat = (band.energy > dynamicThreshold) && (band.energy > band.noiseFloor);

            if (isBeat && band.cooldown <= 0) {
                this._triggerBand(name, band.energy);
                band.cooldown = band.cooldownTime;
            }
        }

        // ── 4. Silence detection ─────────────────────────────────────────────
        if (totalEnergy < 0.02) {
            this.silenceTimer += dt;
            if (this.silenceTimer > 2.0) {
                this.behaviourEngine.triggerSilence();
                this.silenceTimer = 1.0; // don't hammer, pulse at ~1Hz during silence
            }
        } else {
            this.silenceTimer = 0;
        }

        // ── 5. Pass global energy to world (controls ambient breathing) ───────
        // Smooth the raw totalEnergy to prevent jitter and visual lag
        const smoothing = 0.85;
        this._ambientEnergy = this._ambientEnergy * smoothing + totalEnergy * (1 - smoothing);
        this.behaviourEngine.setAmbientEnergy(this._ambientEnergy);
        // Log every 120 frames (~2 sec) so dev can see it's alive without spam
        if (this._frameCount % 120 === 0) {
            const b = this.bands.bass;
            const m = this.bands.mid;
            const t = this.bands.treble;
            console.log(
                `[AudioAnalyser] bass=${b.energy.toFixed(3)}(fast=${b.fastEnv.toFixed(3)}/slow=${b.slowEnv.toFixed(3)})` +
                ` mid=${m.energy.toFixed(3)} treble=${t.energy.toFixed(3)}`
            );
        }
    }

    _triggerBand(name, energy) {
        // Map energy to a clamped strength value for the behaviour engine
        const strength = Math.min(1.5, Math.max(0.4, energy * 3.5));
        switch (name) {
            case 'bass':   this.behaviourEngine.triggerBass(strength);   break;
            case 'mid':    this.behaviourEngine.triggerMid(strength);    break;
            case 'treble': this.behaviourEngine.triggerTreble(strength); break;
        }
    }

    /** Expose live band data for external debug overlays. */
    getDebugInfo() {
        return {
            bass:   { ...this.bands.bass },
            mid:    { ...this.bands.mid },
            treble: { ...this.bands.treble }
        };
    }
}

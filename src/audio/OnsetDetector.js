/**
 * OnsetDetector — Stateful spectral-flux onset detection.
 *
 * Receives a frame of Meyda features and determines whether a bass, mid, or
 * treble onset occurred this frame. All the "magic numbers" that were previously
 * scattered across AudioAnalyser are consolidated here.
 *
 * Algorithm:
 *   1. For each frequency sub-band, compute a per-band spectral flux from the
 *      raw amplitudeSpectrum provided by Meyda.
 *   2. Maintain a rolling median window (~0.5 s) for each band's flux history.
 *      The median acts as an adaptive threshold that self-calibrates to the
 *      song's dynamic range — no manual noise-floor tuning needed.
 *   3. An onset fires when the current band flux exceeds:
 *        median * multiplier + absolute_floor
 *      AND the band cooldown has expired.
 *
 * Each frame call returns an OnsetResult:
 *   { bass: bool, mid: bool, treble: bool,
 *     strength: { bass, mid, treble },
 *     ambientRms: number }
 */
export default class OnsetDetector {
    /**
     * @param {number} sampleRate   AudioContext sampleRate (typically 44100 or 48000)
     * @param {number} bufferSize   Meyda buffer size (should match the analyser's bufferSize)
     */
    constructor(sampleRate = 44100, bufferSize = 512) {
        this.sampleRate  = sampleRate;
        this.bufferSize  = bufferSize;

        // Number of FFT bins in the amplitude spectrum = bufferSize / 2
        const bins = bufferSize / 2;

        // ── Frequency band bin boundaries ─────────────────────────────────────
        // Meyda amplitudeSpectrum: bin k ≈ k * sampleRate / bufferSize Hz
        this._hzPerBin = sampleRate / bufferSize;

        // Bass:   20 – 250 Hz
        // Mid:   250 – 4000 Hz
        // Treble: 4000 – 20000 Hz (capped at nyquist)
        this._bands = {
            bass: {
                minBin: this._hzToBin(20),
                maxBin: this._hzToBin(250),
                cooldown:     0,
                cooldownTime: 0.18,   // seconds — minimum gap between bass onsets
                multiplier:   1.5,    // how many times above the median to trigger
                absFloor:     0.0005, // absolute minimum flux to prevent silent-room hits
                prevAmp: null,        // previous frame amplitude slice for flux computation
                history: [],          // rolling median window
                windowSize: 43        // ~0.5 s at 512/44100 ≈ 11.6 ms per frame
            },
            mid: {
                minBin: this._hzToBin(250),
                maxBin: this._hzToBin(4000),
                cooldown:     0,
                cooldownTime: 0.08,
                multiplier:   1.4,
                absFloor:     0.0003,
                prevAmp: null,
                history: [],
                windowSize: 43
            },
            treble: {
                minBin: this._hzToBin(4000),
                maxBin: Math.min(this._hzToBin(20000), bins - 1),
                cooldown:     0,
                cooldownTime: 0.04,
                multiplier:   1.35,
                absFloor:     0.0002,
                prevAmp: null,
                history: [],
                windowSize: 43
            }
        };
    }

    // ── Public API ─────────────────────────────────────────────────────────────

    /**
     * Process one frame of Meyda features.
     *
     * @param {Object} features   The raw Meyda features object for this frame.
     *   - features.amplitudeSpectrum {Float32Array} — raw spectral magnitudes
     *   - features.rms               {number}        — overall signal loudness (0–1)
     *   - features.energy            {number}        — total signal power
     * @param {number} dt   Delta time in seconds (Engine tick dt, used for cooldown)
     * @returns {{ bass: boolean, mid: boolean, treble: boolean,
     *             strength: { bass: number, mid: number, treble: number },
     *             ambientRms: number }}
     */
    update(features, dt) {
        const amp = features.amplitudeSpectrum;
        const rms = features.rms ?? 0;

        const result = {
            bass:   false,
            mid:    false,
            treble: false,
            strength: { bass: 0, mid: 0, treble: 0 },
            ambientRms: rms
        };

        for (const [name, band] of Object.entries(this._bands)) {
            // ── 1. Tick cooldown ─────────────────────────────────────────────
            if (band.cooldown > 0) band.cooldown = Math.max(0, band.cooldown - dt);

            // ── 2. Compute half-wave rectified spectral flux for this band ───
            // Flux = sum of positive differences between current and previous spectrum.
            // Only counting *increases* makes it transient-sensitive rather than loudness-sensitive.
            const flux = this._bandFlux(amp, band);

            // On the very first frame there's no previous spectrum — skip onset check.
            if (band.prevAmp === null) {
                this._storePrevAmp(amp, band);
                continue;
            }

            // ── 3. Update rolling history & compute adaptive threshold ───────
            band.history.push(flux);
            if (band.history.length > band.windowSize) band.history.shift();

            const threshold = this._median(band.history) * band.multiplier + band.absFloor;

            // ── 4. Onset check ────────────────────────────────────────────────
            if (flux > threshold && band.cooldown === 0) {
                // Normalise flux into a 0–1 strength value, clamped to [0.3, 1.5]
                const raw = Math.min(1.5, Math.max(0.3, (flux / threshold - 1.0) * 1.2 + 0.5));
                result[name] = true;
                result.strength[name] = raw;
                band.cooldown = band.cooldownTime;
            }

            // ── 5. Store spectrum for next frame ─────────────────────────────
            this._storePrevAmp(amp, band);
        }

        return result;
    }

    /** Expose internal state for the SimulationDebugger / future debug overlay. */
    getDebugInfo() {
        const out = {};
        for (const [name, band] of Object.entries(this._bands)) {
            const history = band.history;
            out[name] = {
                latestFlux: history.length ? history[history.length - 1] : 0,
                threshold: history.length
                    ? this._median(history) * band.multiplier + band.absFloor
                    : band.absFloor,
                cooldown: band.cooldown,
                historyLength: history.length
            };
        }
        return out;
    }

    // ── Private helpers ────────────────────────────────────────────────────────

    /** Convert Hz to the nearest FFT bin index. */
    _hzToBin(hz) {
        return Math.round(hz / this._hzPerBin);
    }

    /**
     * Half-wave rectified spectral flux for a frequency sub-band.
     * Only counts spectral *increases* (positive differences).
     */
    _bandFlux(amp, band) {
        let flux = 0;
        const prev = band.prevAmp;
        if (!prev) return 0;
        for (let i = band.minBin; i <= band.maxBin && i < amp.length; i++) {
            const diff = amp[i] - prev[i];
            if (diff > 0) flux += diff;
        }
        return flux;
    }

    /** Store a copy of the current amplitude slice for the next frame's flux computation. */
    _storePrevAmp(amp, band) {
        const len = band.maxBin - band.minBin + 1;
        if (!band.prevAmp || band.prevAmp.length !== len) {
            band.prevAmp = new Float32Array(len);
        }
        for (let i = 0; i < len; i++) {
            band.prevAmp[i] = amp[band.minBin + i] ?? 0;
        }
    }

    /** Compute the median of a numeric array without mutating it. */
    _median(arr) {
        if (arr.length === 0) return 0;
        const sorted = arr.slice().sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        return sorted.length % 2 === 0
            ? (sorted[mid - 1] + sorted[mid]) / 2
            : sorted[mid];
    }
}

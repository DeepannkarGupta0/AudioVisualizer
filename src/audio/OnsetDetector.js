/**
 * OnsetDetector — Stateful spectral-flux onset detection + live band envelopes.
 *
 * Uses a power-shaped normalized level + higher noise gate so compressed pop/EDM
 * tracks still breathe cleanly between quiet pools and explosive bass drops.
 */
export default class OnsetDetector {
    /**
     * @param {number} [sampleRate=44100]  AudioContext sampleRate
     * @param {number} [bufferSize=1024]   Meyda FFT buffer size
     */
    constructor(sampleRate = 44100, bufferSize = 1024) {
        this.sampleRate = sampleRate;
        this.bufferSize = bufferSize;

        const bins = bufferSize / 2;
        this._hzPerBin = sampleRate / bufferSize;

        // Skip bin 0 (DC offset) so low-end detection is pure sub/kick energy.
        this._bands = {
            bass: {
                minBin: Math.max(1, this._hzToBin(32)),
                maxBin: Math.max(2, this._hzToBin(200)),
                cooldown: 0,
                cooldownTime: 0.24,
                multiplier: 2.15,
                absFloor: 0.45,
                prevAmp: null,
                history: [],
                windowSize: 43,
                peakEnv: 1.0,
                rawEnergy: 0
            },
            mid: {
                minBin: Math.max(1, this._hzToBin(240)),
                maxBin: Math.min(bins - 1, this._hzToBin(3200)),
                cooldown: 0,
                cooldownTime: 0.09,
                multiplier: 1.45,
                absFloor: 0.14,
                prevAmp: null,
                history: [],
                windowSize: 43,
                peakEnv: 1.0,
                rawEnergy: 0
            },
            treble: {
                minBin: Math.max(1, this._hzToBin(3600)),
                maxBin: Math.min(bins - 1, this._hzToBin(16000)),
                cooldown: 0,
                cooldownTime: 0.05,
                multiplier: 1.4,
                absFloor: 0.09,
                prevAmp: null,
                history: [],
                windowSize: 43,
                peakEnv: 1.0,
                rawEnergy: 0
            }
        };

        this._rmsPeak = 0.08;
    }

    update(features, dt) {
        const amp = features.amplitudeSpectrum;
        const rms = features.rms ?? 0;

        this._rmsPeak = Math.max(0.05, Math.max(rms, this._rmsPeak * (1 - Math.min(1, dt * 0.25))));
        const rawRms = Math.min(1, Math.max(0, (rms / this._rmsPeak - 0.08) / 0.92));
        const normRms = Math.pow(rawRms, 1.25);

        const result = {
            bass: false,
            mid: false,
            treble: false,
            strength: { bass: 0, mid: 0, treble: 0 },
            levels: { bass: 0, mid: 0, treble: 0 },
            ambientRms: normRms
        };

        if (!amp || amp.length === 0) return result;

        for (const [name, band] of Object.entries(this._bands)) {
            if (band.cooldown > 0) band.cooldown = Math.max(0, band.cooldown - dt);

            let sum = 0;
            let count = 0;
            for (let i = band.minBin; i <= band.maxBin && i < amp.length; i++) {
                sum += amp[i];
                count++;
            }
            const meanMag = count > 0 ? sum / count : 0;
            band.rawEnergy = meanMag;

            const minPeak = name === 'bass' ? 0.9 : name === 'mid' ? 0.4 : 0.14;
            band.peakEnv = Math.max(minPeak, Math.max(meanMag, band.peakEnv * (1 - Math.min(1, dt * 0.20))));

            // Higher noise gate + contrast exponent keeps quiet gaps glossy & calm
            const noiseGate = name === 'bass' ? 0.18 : name === 'mid' ? 0.14 : 0.10;
            const linear = Math.min(1.0, Math.max(0.0, (meanMag / band.peakEnv - noiseGate) / (1.0 - noiseGate)));
            result.levels[name] = Math.pow(linear, name === 'bass' ? 1.35 : 1.2);

            const flux = this._bandFlux(amp, band);

            if (band.prevAmp === null) {
                this._storePrevAmp(amp, band);
                continue;
            }

            const threshold = (band.history.length > 0 ? this._median(band.history) : 0) * band.multiplier + band.absFloor;
            band.history.push(flux);
            if (band.history.length > band.windowSize) band.history.shift();

            if (flux > threshold && band.cooldown === 0) {
                const raw = Math.min(1.4, Math.max(0.3, (flux / threshold - 1.0) * 1.05 + 0.45));
                result[name] = true;
                result.strength[name] = raw;
                band.cooldown = band.cooldownTime;
            }

            this._storePrevAmp(amp, band);
        }

        return result;
    }

    getDebugInfo() {
        const out = {};
        for (const [name, band] of Object.entries(this._bands)) {
            const history = band.history;
            out[name] = {
                latestFlux: history.length ? history[history.length - 1] : 0,
                threshold: history.length
                    ? this._median(history) * band.multiplier + band.absFloor
                    : band.absFloor,
                level: band.rawEnergy,
                peak: band.peakEnv,
                cooldown: band.cooldown,
                historyLength: history.length
            };
        }
        return out;
    }

    _hzToBin(hz) {
        return Math.round(hz / this._hzPerBin);
    }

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

    _storePrevAmp(amp, band) {
        const len = band.maxBin - band.minBin + 1;
        if (!band.prevAmp || band.prevAmp.length !== len) {
            band.prevAmp = new Float32Array(len);
        }
        for (let i = 0; i < len; i++) {
            band.prevAmp[i] = amp[band.minBin + i] ?? 0;
        }
    }

    _median(arr) {
        if (arr.length === 0) return 0;
        const sorted = arr.slice().sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        return sorted.length % 2 === 0
            ? (sorted[mid - 1] + sorted[mid]) / 2
            : sorted[mid];
    }
}

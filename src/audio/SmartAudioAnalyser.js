import Meyda from 'meyda';
import OnsetDetector from './OnsetDetector.js';

/**
 * SmartAudioAnalyser — Dual-path low-latency audio analyzer supporting:
 *   - Default track playback (song.mp3 / song.ogg)
 *   - Drag-and-drop or picked local audio files (.mp3, .wav, .ogg, .flac, .m4a)
 *   - Live microphone input (getUserMedia, routed with zero speaker feedback)
 *
 * Signal graph:
 *   source -> coilFilter (lowpass 180Hz) -> coilAnalyser (fftSize 1024) [read every frame]
 *          -> meydaAnalyser (1024-FFT queued frames)                    [mid/treble + onsets]
 *          -> gainNode -> destination                                  [file/URL modes only]
 */
export default class SmartAudioAnalyser {
    /**
     * @param {import('../simulation/behaviour/BehaviourEngine.js').default} behaviourEngine
     */
    constructor(behaviourEngine) {
        this.behaviourEngine = behaviourEngine;
        this.isInitialized = false;
        this.mode = 'none'; // 'none' | 'file' | 'mic'
        this.trackName = 'No track';

        this._bufferSize = 1024;
        this._meydaAnalyser = null;

        this.context = null;
        this.audioElement = null;
        this.source = null;
        this._micStream = null;
        this._objectUrl = null;
        this._gainNode = null;
        this._volume = 0.9;

        this._coilFilter = null;
        this._coilAnalyser = null;
        this._coilTimeBuf = null;
        this._coilPeak = 0.14;

        this._featureQueue = [];
        this._maxQueueSize = 8;
        this._latestFeatures = null;

        this._onsetDetector = null;
        this._ambientEnergy = 0;
        this._frameCount = 0;
        this._silenceTimer = 0;

        this._levels = { bass: 0, mid: 0, treble: 0 };
        this.lastCoilBass = 0;
        this.lastAudioTime = 0;
    }

    async _ensureContext() {
        if (!this.context) {
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            this.context = new AudioContext();
        }
        if (this.context.state === 'suspended') {
            await this.context.resume();
        }
        if (!this._gainNode) {
            this._gainNode = this.context.createGain();
            this._gainNode.gain.value = this._volume;
            this._gainNode.connect(this.context.destination);
        }
        if (!this._coilFilter) {
            this._coilFilter = this.context.createBiquadFilter();
            this._coilFilter.type = 'lowpass';
            this._coilFilter.frequency.value = 180;
            this._coilFilter.Q.value = 0.9;

            this._coilAnalyser = this.context.createAnalyser();
            this._coilAnalyser.fftSize = 1024;
            this._coilAnalyser.smoothingTimeConstant = 0.0;
            this._coilTimeBuf = new Float32Array(this._coilAnalyser.fftSize);
            this._coilFilter.connect(this._coilAnalyser);
        }
        if (!this._onsetDetector) {
            this._onsetDetector = new OnsetDetector(this.context.sampleRate, this._bufferSize);
        }
    }

    _teardownActiveSource() {
        if (this._meydaAnalyser) {
            try { this._meydaAnalyser.stop(); } catch { /* ignore */ }
            this._meydaAnalyser = null;
        }
        if (this.source) {
            try { this.source.disconnect(); } catch { /* ignore */ }
            this.source = null;
        }
        if (this.audioElement) {
            try { this.audioElement.pause(); } catch { /* ignore */ }
            this.audioElement.src = '';
            this.audioElement = null;
        }
        if (this._micStream) {
            this._micStream.getTracks().forEach((t) => t.stop());
            this._micStream = null;
        }
        if (this._objectUrl) {
            URL.revokeObjectURL(this._objectUrl);
            this._objectUrl = null;
        }
        this._featureQueue.length = 0;
        this._latestFeatures = null;
        this._levels = { bass: 0, mid: 0, treble: 0 };
        this._coilPeak = 0.14;
        this.lastCoilBass = 0;
        this.lastAudioTime = 0;
    }

    _attachAnalysisGraph(source, routeToSpeakers) {
        this.source = source;
        if (routeToSpeakers && this._gainNode) {
            source.connect(this._gainNode);
        }
        source.connect(this._coilFilter);

        this._meydaAnalyser = Meyda.createMeydaAnalyzer({
            audioContext: this.context,
            source,
            bufferSize: this._bufferSize,
            featureExtractors: ['amplitudeSpectrum', 'rms', 'energy'],
            callback: (features) => {
                const snapshot = {
                    amplitudeSpectrum: features.amplitudeSpectrum
                        ? new Float32Array(features.amplitudeSpectrum)
                        : null,
                    rms: features.rms ?? 0,
                    energy: features.energy ?? 0
                };
                this._latestFeatures = snapshot;
                this._featureQueue.push(snapshot);
                if (this._featureQueue.length > this._maxQueueSize) {
                    this._featureQueue.shift();
                }
            }
        });
        this._meydaAnalyser.start();
        this.isInitialized = true;
    }

    async init(audioUrl, label = null) {
        await this._ensureContext();
        this._teardownActiveSource();

        const resolvedUrl = new URL(audioUrl, window.location.href).href;
        const audio = new Audio();
        audio.crossOrigin = 'anonymous';
        audio.src = resolvedUrl;
        audio.loop = true;

        const mediaSrc = this.context.createMediaElementSource(audio);
        this.audioElement = audio;
        this.mode = 'file';
        this.trackName = label || resolvedUrl.split('/').pop() || 'Audio';
        this._attachAnalysisGraph(mediaSrc, true);

        try {
            await audio.play();
        } catch (err) {
            await this.context.resume();
            await audio.play();
        }
        console.log('[SmartAudio] Playing URL:', this.trackName);
    }

    async loadFile(file) {
        await this._ensureContext();
        this._teardownActiveSource();

        const url = URL.createObjectURL(file);
        this._objectUrl = url;

        const audio = new Audio();
        audio.src = url;
        audio.loop = true;

        const mediaSrc = this.context.createMediaElementSource(audio);
        this.audioElement = audio;
        this.mode = 'file';
        this.trackName = file.name;
        this._attachAnalysisGraph(mediaSrc, true);

        await audio.play();
        console.log('[SmartAudio] Playing local file:', file.name);
    }

    async useMic() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            throw new Error('Microphone API unavailable in this browser context.');
        }
        await this._ensureContext();
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        this._teardownActiveSource();
        this._micStream = stream;

        const micSrc = this.context.createMediaStreamSource(stream);
        this.mode = 'mic';
        this.trackName = 'Live Microphone';
        // Never route mic straight to speakers (prevents feedback howl)
        this._attachAnalysisGraph(micSrc, false);
        console.log('[SmartAudio] Live microphone active.');
    }

    togglePlayPause() {
        if (this.mode !== 'file' || !this.audioElement) return false;
        if (this.audioElement.paused) {
            this.context?.resume?.();
            this.audioElement.play().catch(() => {});
            return true;
        }
        this.audioElement.pause();
        return false;
    }

    seek(fraction) {
        if (this.mode !== 'file' || !this.audioElement || !Number.isFinite(this.audioElement.duration)) return;
        const f = Math.max(0, Math.min(1, fraction));
        this.audioElement.currentTime = f * this.audioElement.duration;
    }

    setVolume(v) {
        this._volume = Math.max(0, Math.min(1, v));
        if (this._gainNode) this._gainNode.gain.value = this._volume;
    }

    getPlaybackState() {
        const audio = this.audioElement;
        return {
            mode: this.mode,
            trackName: this.trackName,
            playing: this.mode === 'mic' ? true : Boolean(audio && !audio.paused),
            currentTime: audio ? audio.currentTime : 0,
            duration: audio && Number.isFinite(audio.duration) ? audio.duration : 0,
            volume: this._volume
        };
    }

    _readCoilCurrent(dt) {
        if (!this._coilAnalyser || !this._coilTimeBuf) return 0;
        this._coilAnalyser.getFloatTimeDomainData(this._coilTimeBuf);

        let sumSq = 0;
        const n = this._coilTimeBuf.length;
        for (let i = 0; i < n; i++) {
            const v = this._coilTimeBuf[i];
            sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / n);

        // Adaptive peak envelope (~5s slow falloff) with strict silence gate for crisp beat gaps
        this._coilPeak = Math.max(0.10, Math.max(rms, this._coilPeak * (1 - Math.min(1, dt * 0.20))));
        const gate = 0.22;
        const norm = Math.min(1.0, Math.max(0.0, (rms / this._coilPeak - gate) / (1.0 - gate)));
        return Math.pow(norm, 1.3);
    }

    update(dt) {
        if (!this.isInitialized || !this._onsetDetector) return;

        this._frameCount++;

        const paused = this.mode === 'file' && this.audioElement && this.audioElement.paused;
        const liveCoilBass = paused ? 0 : this._readCoilCurrent(dt);
        this.lastCoilBass = liveCoilBass;
        this.lastAudioTime = this.audioElement ? this.audioElement.currentTime : 0;

        if (this._featureQueue.length > 0) {
            const perFrameDt = dt / this._featureQueue.length;
            let bassHit = 0;
            let midHit = 0;
            let trebleHit = 0;
            let lastAmbient = this._ambientEnergy;

            while (this._featureQueue.length > 0) {
                const features = this._featureQueue.shift();
                const onset = this._onsetDetector.update(features, perFrameDt);

                if (onset.bass) bassHit = Math.max(bassHit, onset.strength.bass);
                if (onset.mid) midHit = Math.max(midHit, onset.strength.mid);
                if (onset.treble) trebleHit = Math.max(trebleHit, onset.strength.treble);

                this._levels = onset.levels;
                lastAmbient = onset.ambientRms;
            }

            if (bassHit > 0) this.behaviourEngine.triggerBass(bassHit);
            if (midHit > 0) this.behaviourEngine.triggerMid(midHit);
            if (trebleHit > 0) this.behaviourEngine.triggerTreble(trebleHit);

            const smooth = Math.min(1, dt * 8.0);
            this._ambientEnergy += (lastAmbient - this._ambientEnergy) * smooth;
        }

        if (paused) {
            this.behaviourEngine.setAudioLevels({ bass: 0, mid: 0, treble: 0, rms: 0 });
            this.behaviourEngine.setAmbientEnergy(0);
        } else {
            this.behaviourEngine.setAudioLevels({
                bass: liveCoilBass,
                mid: this._levels.mid,
                treble: this._levels.treble,
                rms: this._ambientEnergy
            });
            this.behaviourEngine.setAmbientEnergy(this._ambientEnergy);
        }

        const energy = paused ? 0 : (this._latestFeatures?.energy ?? 0);
        if (energy < 0.002 && liveCoilBass < 0.01) {
            this._silenceTimer += dt;
            if (this._silenceTimer > 0.8) {
                this.behaviourEngine.triggerSilence();
                this._silenceTimer = 0.4;
            }
        } else {
            this._silenceTimer = 0;
        }
    }

    getDebugInfo() {
        const onset = this._onsetDetector?.getDebugInfo() ?? {};
        return {
            bass: { energy: this._levels.bass, ...onset.bass },
            mid: { energy: this._levels.mid, ...onset.mid },
            treble: { energy: this._levels.treble, ...onset.treble },
            rms: this._latestFeatures?.rms ?? 0,
            ambientEnergy: this._ambientEnergy
        };
    }
}

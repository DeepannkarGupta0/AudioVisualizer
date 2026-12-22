/**
 * BehaviourEngine — Drives the raymarched ferrofluid electromagnet directly
 * from live audio envelopes and overlapping radial shockwaves.
 *
 * No random 360° smacks, no hard-resetting single ripple, no legacy unused solvers.
 */
export default class BehaviourEngine {
    constructor() {
        this.time = 0;
        this.ambientEnergy = 0;

        // Live audio targets (updated every frame by SmartAudioAnalyser)
        this.targetBass = 0;
        this.targetMid = 0;
        this.targetTreble = 0;
        this.targetRms = 0;

        // Smoothed continuous envelopes
        this.bassEnv = 0;
        this.midEnv = 0;
        this.trebleEnv = 0;
        this.rmsEnv = 0;

        // Fast decaying transient punches (0ms-lag kicks)
        this.bassPunch = 0;
        this.midPunch = 0;
        this.treblePunch = 0;

        // Overlapping radial bass waves (never snaps previous wave out of existence!)
        this.waves = [];
        this.maxWaves = 5;

        // Smooth regional mid-frequency lobe drift (incommensurate gentle motion)
        this.lobePhaseA = 0;
        this.lobePhaseB = 1.7;

        // Debug keyboard controls
        this._boundKeyDown = this._onKeyDown.bind(this);
        window.addEventListener('keydown', this._boundKeyDown);

        console.log(
            '[BehaviourEngine] Debug controls ready:\n' +
            '  [B] — Bass pulse\n' +
            '  [M] — Mid swell\n' +
            '  [T] — Treble shimmer\n' +
            '  [S] — Silence (settle flat)'
        );
    }

    setAudioLevels({ bass = 0, mid = 0, treble = 0, rms = 0 }) {
        this.targetBass = bass;
        this.targetMid = mid;
        this.targetTreble = treble;
        this.targetRms = rms;
    }

    setAmbientEnergy(energy) {
        this.ambientEnergy = Math.max(0, Math.min(1, energy));
    }

    triggerBass(strength = 1.0) {
        const s = Math.min(1.2, Math.max(0.25, strength));
        // Subtle radial shockwave accent only; main height stays locked to real <180Hz coil current
        this.bassPunch = Math.min(0.22, Math.max(this.bassPunch, s * 0.14));

        this.waves.push({
            radius: 0.0,
            amp: Math.min(0.45, 0.16 + s * 0.18),
            speed: 3.2 + s * 0.6
        });
        if (this.waves.length > this.maxWaves) {
            this.waves.shift();
        }
    }

    triggerMid(strength = 1.0) {
        const s = Math.min(1.2, Math.max(0.2, strength));
        this.midPunch = Math.min(1.0, Math.max(this.midPunch, s * 0.65));
    }

    triggerTreble(strength = 1.0) {
        const s = Math.min(1.2, Math.max(0.15, strength));
        this.treblePunch = Math.min(1.0, Math.max(this.treblePunch, s * 0.6));
    }

    triggerSilence() {
        this.targetBass = 0;
        this.targetMid = 0;
        this.targetTreble = 0;
        this.targetRms = 0;
    }

    update(dt) {
        const safeDt = Math.min(dt, 0.05);
        this.time += safeDt;

        const follow = (cur, target, attack, release) => {
            const rate = target > cur ? attack : release;
            return cur + (target - cur) * Math.min(1, rate * safeDt);
        };

        // Ultra-tight coil envelope tracking (minimal phase lag!)
        this.bassEnv   = follow(this.bassEnv,   this.targetBass,   80.0, 26.0);
        this.midEnv    = follow(this.midEnv,    this.targetMid,    24.0, 8.0);
        this.trebleEnv = follow(this.trebleEnv, this.targetTreble, 28.0, 10.0);
        this.rmsEnv    = follow(this.rmsEnv,    this.targetRms,    14.0, 5.0);

        this.bassPunch   *= Math.exp(-20.0 * safeDt);
        this.midPunch    *= Math.exp(-9.0 * safeDt);
        this.treblePunch *= Math.exp(-14.0 * safeDt);
        if (this.bassPunch < 0.001) this.bassPunch = 0;
        if (this.midPunch < 0.001) this.midPunch = 0;
        if (this.treblePunch < 0.001) this.treblePunch = 0;

        // Advance & cull overlapping radial waves quickly so they don't lag onto the offbeat
        for (let i = this.waves.length - 1; i >= 0; i--) {
            const w = this.waves[i];
            w.radius += w.speed * safeDt;
            w.amp *= Math.exp(-6.5 * safeDt);
            if (w.amp < 0.015 || w.radius > 1.6) {
                this.waves.splice(i, 1);
            }
        }

        // Gentle organic phase drift for regional magnetic swelling
        this.lobePhaseA += safeDt * (0.38 + this.midEnv * 0.55);
        this.lobePhaseB += safeDt * (0.23 + this.bassEnv * 0.25);
    }

    /**
     * Evaluate combined radial wave boost at normalized radial distance r ∈ [0, 1].
     */
    sampleWaves(r) {
        let sum = 0;
        for (let i = 0; i < this.waves.length; i++) {
            const w = this.waves[i];
            const d = (r - w.radius) / 0.22;
            sum += w.amp * Math.exp(-d * d);
        }
        return Math.min(1.0, sum);
    }

    getBlobState() {
        // Locked directly to real-time <180Hz coil current + tiny kick wave accent
        const magDrive = Math.min(1.25, this.bassEnv * 1.08 + this.bassPunch);
        const midDrive = Math.min(1.0, this.midEnv * 0.72 + this.midPunch * 0.45);
        const trebleDrive = Math.min(1.0, this.trebleEnv * 0.7 + this.treblePunch * 0.5);

        return {
            time: this.time,
            magDrive,
            bassEnv: this.bassEnv,
            midDrive,
            trebleDrive,
            rmsEnv: this.rmsEnv,
            lobePhaseA: this.lobePhaseA,
            lobePhaseB: this.lobePhaseB,
            sampleWaves: (r) => this.sampleWaves(r)
        };
    }

    _onKeyDown(e) {
        switch (e.key.toLowerCase()) {
            case 'b': this.triggerBass(0.9 + Math.random() * 0.35);     break;
            case 'm': this.triggerMid(0.65 + Math.random() * 0.4);      break;
            case 't': this.triggerTreble(0.55 + Math.random() * 0.5);   break;
            case 's': this.triggerSilence();                            break;
        }
    }

    dispose() {
        window.removeEventListener('keydown', this._boundKeyDown);
    }
}

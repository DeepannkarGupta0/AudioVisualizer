import CentralPulse from '../events/types/CentralPulse.js';
import RipplePulse  from '../events/types/RipplePulse.js';

/**
 * BehaviourEngine — Maps high-level audio intent to simulation events.
 *
 * Responsibilities:
 *   - Translate musical events (Bass, Mid, Treble, Silence) into MagneticEvents.
 *   - Inject those events into the EventQueue AND spawn real Ripple waves via RippleEngine.
 *   - Expose debug controls so each event type can be triggered manually.
 *
 * Zero rendering logic.
 * Zero FFT / audio analysis.
 * Zero simulation physics.
 */
export default class BehaviourEngine {
    /**
     * @param {import('../events/EventQueue.js').default} eventQueue
     * @param {import('../world/MagneticWorld.js').default} world
     * @param {import('../waves/RippleEngine.js').default} rippleEngine
     */
    constructor(eventQueue, world, rippleEngine) {
        this.eventQueue   = eventQueue;
        this.world        = world;
        this.rippleEngine = rippleEngine;  // ← CRITICAL: needed to spawn actual expanding waves

        // ── Bass State Machine ───────────────────────────────────────────────
        this.bassState  = 'IDLE'; // 'IDLE', 'ATTACK', 'HOLD', 'RELEASE'
        this.bassTimer  = 0;
        this.bassEnergy = 0;

        // ── Phase B: optional formation debug reference (set via setFormationSolver) ──
        this._formationSolver = null;

        // ── Debug keyboard controls ──────────────────────────────────────────
        this._boundKeyDown = this._onKeyDown.bind(this);
        window.addEventListener('keydown', this._boundKeyDown);

        console.log(
            '[BehaviourEngine] Debug controls ready:\n' +
            '  [B] — Bass hit\n' +
            '  [M] — Mid burst\n' +
            '  [T] — Treble scatter\n' +
            '  [S] — Silence (ambient)\n' +
            '  [F] — Toggle FormationSolver diagnostic log'
        );
    }

    // ─────────────────────────────────────────────────────────────────────────
    //  Public trigger API — called by AudioAnalyser or manually via debug.
    //  Each method encodes the editorial intent for that frequency band.
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Bass hit — Modulates the permanent CentralMagnet and spawns an outward shockwave.
     * @param {number} [strength=1.0] Normalised band energy 0–2+
     */
    triggerBass(strength = 1.0) {
        // 1. Transition to ATTACK phase
        this.bassState = 'ATTACK';
        this.bassTimer = 0;
        this.bassEnergy = strength;

        // 2. Excite the permanent CentralMagnet to briefly enhance the spike's peak.
        //    Keep this low — the CentralMagnet's decayRate will return it to baseline
        //    in ~0.3s, which is what allows the spike to fall back.
        this.world.centralMagnet.excite(0.3 + strength * 0.3);

        // 3. Inject a CentralPulse into the EventQueue so EnergyField has real data.
        //    This is what actually drives the pressure solver spike.
        //    Short lifetime is critical — it must die quickly so gravity can pull the surface back.
        this.eventQueue.world.addEvent(new CentralPulse({
            strength: 0.5 + strength * 0.5,   // 0.5–1.0 — enough for a clear spike
            radius:   0.06 + strength * 0.04, // tighter focus at center to form a sharp spike, not a mountain
            lifetime: 0.15 + strength * 0.1   // 0.15–0.25s — spike fires fast, dies fast
        }));

        console.log(`[BehaviourEngine] BASS ATTACK — strength ${strength.toFixed(2)}`);
    }

    /**
     * Mid burst — Spawns concentric waves from the center to represent middle frequencies.
     * @param {number} [strength=1.0]
     */
    triggerMid(strength = 1.0) {
        const count = 1 + Math.round(strength * 2); // 1–3 ripples per mid event

        for (let i = 0; i < count; i++) {
            // Spawn an expanding ring wave in the RippleEngine (visual travelling wave)
            this.rippleEngine.spawnRipple({
                origin:    { x: 0, z: 0 },
                energy:    0.3 + strength * 0.4,
                speed:     0.8 + strength * 0.3 + (i * 0.2),
                decay:     0.7,
                thickness: 0.1 + strength * 0.05
            });

            // Also inject a RipplePulse into the EventQueue so EnergyField
            // registers a localised energy source for the pressure solver.
            const angle = (i / count) * Math.PI * 2;
            const r = 0.3 + Math.random() * 0.5;
            this.eventQueue.world.addEvent(new RipplePulse({
                position: { x: Math.cos(angle) * r, z: Math.sin(angle) * r },
                velocity: { x: (Math.random() - 0.5) * 0.3, z: (Math.random() - 0.5) * 0.3 },
                strength: 0.5 + strength * 0.6,
                lifetime: 0.4 + strength * 0.3
            }));
        }

        console.log(`[BehaviourEngine] MID   — ${count} ripples, str ${strength.toFixed(2)}`);
    }

    /**
     * Treble scatter — very fast concentric micro-waves from the center.
     * @param {number} [strength=1.0]
     */
    triggerTreble(strength = 1.0) {
        const count = 2 + Math.round(strength * 3);

        for (let i = 0; i < count; i++) {
            // Tiny, fast concentric ripples for the treble "sparkle" feel
            this.rippleEngine.spawnRipple({
                origin:    { x: 0, z: 0 },
                energy:    0.1 + strength * 0.2,
                speed:     1.5 + Math.random() * 0.8,
                decay:     2.0,
                thickness: 0.05 + Math.random() * 0.03
            });

            // Scatter small RipplePulse events at random positions around the dish
            // so the EnergyField has surface-wide treble texture.
            const angle = Math.random() * Math.PI * 2;
            const r = 0.2 + Math.random() * 1.2;
            this.eventQueue.world.addEvent(new RipplePulse({
                position: { x: Math.cos(angle) * r, z: Math.sin(angle) * r },
                velocity: { x: (Math.random() - 0.5) * 0.2, z: (Math.random() - 0.5) * 0.2 },
                strength: 0.2 + strength * 0.3,
                radius:   0.12 + Math.random() * 0.08,
                lifetime: 0.2 + strength * 0.15
            }));
        }

        console.log(`[BehaviourEngine] TREBLE — ${count} micro sparks, str ${strength.toFixed(2)}`);
    }

    /**
     * Silence — ambient resting state.
     * Relaxes the permanent magnets back to baseline so the visualizer rests flat.
     * @param {number} [strength=0.15]
     */
    triggerSilence(strength = 0.15) {
        // Relax the permanent central magnet
        this.world.centralMagnet.relax();
    }

    // ─────────────────────────────────────────────────────────────────────────
    //  State Machine Update
    // ─────────────────────────────────────────────────────────────────────────

    update(dt) {
        if (this.bassState === 'IDLE') return;

        this.bassTimer += dt;

        if (this.bassState === 'ATTACK') {
            // Wait for the magnet to reach its peak (attackRate = 25.0, so ~0.08s is plenty)
            if (this.bassTimer >= 0.08) {
                this.bassState = 'HOLD';
                this.bassTimer = 0;
            }
        } else if (this.bassState === 'HOLD') {
            // Hold at the peak to store energy before releasing
            if (this.bassTimer >= 0.05) {
                this.bassState = 'RELEASE';
                this.bassTimer = 0;

                // ── The Release Phase ──
                // 1. Relax the magnet so the center spike falls
                this.world.centralMagnet.relax();

                // 2. Spawn the ripple precisely as the spike begins to fall
                const strength = this.bassEnergy;
                this.rippleEngine.spawnRipple({
                    origin:    { x: 0, z: 0 },
                    energy:    0.5 + strength * 0.4,
                    speed:     1.4 + strength * 0.4,
                    decay:     0.8,
                    thickness: 0.15 + strength * 0.05
                });
                
                console.log(`[BehaviourEngine] BASS RELEASE — ripple spawned`);
            }
        } else if (this.bassState === 'RELEASE') {
            // Wait out the decay before allowing a full idle reset (though new hits interrupt this)
            if (this.bassTimer >= 0.2) {
                this.bassState = 'IDLE';
                this.bassTimer = 0;
            }
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    /**
     * Update the global ambient energy scalar based on continuous audio analysis.
     * Called each frame by AudioAnalyser with a smoothed total energy value (0‑1).
     * This drives the liquid's breathing and overall visual intensity.
     * @param {number} energy Normalised total energy (0–1)
     */
    setAmbientEnergy(energy) {
        // Clamp to safe range and forward to world state.
        const clamped = Math.max(0, Math.min(1, energy));
        this.world.setGlobalEnergy(clamped);
    }

    //  Debug keyboard handler
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Inject a FormationSolver reference so the 'F' debug key works.
     * Called by Engine after both BehaviourEngine and FormationSolver are constructed.
     * @param {import('../formation/FormationSolver.js').default} formationSolver
     */
    setFormationSolver(formationSolver) {
        this._formationSolver = formationSolver;
    }

    _onKeyDown(e) {
        switch (e.key.toLowerCase()) {
            case 'b': this.triggerBass(0.8 + Math.random() * 0.6);      break;
            case 'm': this.triggerMid(0.6 + Math.random() * 0.6);       break;
            case 't': this.triggerTreble(0.5 + Math.random() * 0.7);    break;
            case 's': this.triggerSilence(0.12 + Math.random() * 0.06); break;
            // Phase B: toggle FormationSolver diagnostic output
            case 'f':
                if (this._formationSolver) {
                    this._formationSolver.toggleDebug();
                } else {
                    console.warn('[BehaviourEngine] No FormationSolver attached — call setFormationSolver() first.');
                }
                break;
        }
    }

    /** Release keyboard listeners on teardown. */
    dispose() {
        window.removeEventListener('keydown', this._boundKeyDown);
    }
}

import MagneticEvent from '../MagneticEvent.js';

/**
 * CentralMagnet — A permanent magnetic event that anchors the fluid at the center.
 * 
 * Unlike transient pulses, this event never dies. It has a baseline strength that
 * can be modulated by audio behaviours (e.g., Bass hits) and smoothly decays back 
 * to its baseline.
 */
export default class CentralMagnet extends MagneticEvent {
    /**
     * @param {Object} opts
     * @param {number} [opts.baseStrength=0.0] The resting energy of the magnet (flat)
     * @param {number} [opts.radius=0.4] The radius of the magnetic pole
     */
    constructor({ baseStrength = 0.0, radius = 0.4 } = {}) {
        // Initialize as a permanent event (no lifetime)
        super({
            position: { x: 0, z: 0 },
            velocity: { x: 0, z: 0 },
            strength: baseStrength,
            radius: radius,
            falloff: 2.0 // Sharper peak in the center
        });

        this.baseStrength = baseStrength;
        this.targetStrength = baseStrength;
        this.currentStrength = baseStrength;
        this.decayRate = 8.0;   // Faster decay for snappier visualizer feel
        this.attackRate = 25.0; // Faster attack
    }

    /**
     * Modulate the magnet's strength. Used by BehaviourEngine for Bass hits.
     * @param {number} additionalStrength 
     */
    excite(additionalStrength) {
        this.targetStrength = this.baseStrength + additionalStrength;
    }

    /**
     * Relax back to baseline. Used during silence.
     */
    relax() {
        this.targetStrength = this.baseStrength;
    }

    update(dt) {
        // Smoothly interpolate current strength towards target strength
        if (this.targetStrength > this.currentStrength) {
            this.currentStrength += (this.targetStrength - this.currentStrength) * this.attackRate * dt;
        } else {
            this.currentStrength += (this.targetStrength - this.currentStrength) * this.decayRate * dt;
        }
    }

    getCurrentStrength() {
        return this.currentStrength;
    }

    isDead() {
        return false; // Permanent event
    }
}

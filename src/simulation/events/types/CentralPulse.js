import MagneticEvent from '../MagneticEvent.js';

/**
 * CentralPulse
 * 
 * Represents a large, stationary, high-strength magnetic impact.
 * Used for deep bass hits at the center of the sculpture.
 */
export default class CentralPulse extends MagneticEvent {
    constructor(opts = {}) {
        // Force stationary position, allow strength/radius/lifetime overrides
        super({
            position: { x: 0, z: 0 },
            velocity: { x: 0, z: 0 },
            strength: opts.strength ?? 1.5,
            radius: opts.radius ?? 0.8,
            falloff: opts.falloff ?? 2.0, // sharper falloff
            lifetime: opts.lifetime ?? 0.8
        });
    }

    /**
     * Override to provide a more explosive, non-linear fade out.
     */
    getCurrentStrength() {
        // Exponential decay: strength drops quickly at first
        const fade = Math.pow(1.0 - this.decay, 3);
        return this.strength * fade;
    }
}

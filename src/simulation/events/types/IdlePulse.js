import MagneticEvent from '../MagneticEvent.js';

/**
 * IdlePulse
 * 
 * Represents slow, long-lifetime ambient breathing.
 * Very low strength, very soft falloff, gentle decay.
 */
export default class IdlePulse extends MagneticEvent {
    constructor(opts = {}) {
        super({
            position: opts.position ?? { x: 0, z: 0 },
            velocity: { x: 0, z: 0 }, // idle pulses generally don't drift
            strength: opts.strength ?? 0.15,
            radius: opts.radius ?? 1.2, // wide coverage
            falloff: opts.falloff ?? 0.5, // extremely soft edge
            lifetime: opts.lifetime ?? 4.0
        });
    }

    /**
     * Override to provide a smooth sine-wave-like swell and fade.
     */
    getCurrentStrength() {
        // Sine wave mapped from 0 to PI based on decay (0 to 1)
        // This makes the pulse fade IN and then fade OUT smoothly.
        const fade = Math.sin(this.decay * Math.PI);
        return this.strength * fade;
    }
}

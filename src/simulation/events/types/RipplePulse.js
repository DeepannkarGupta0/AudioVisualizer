import MagneticEvent from '../MagneticEvent.js';

/**
 * RipplePulse
 * 
 * Represents localized mid-frequency ripples.
 * Can be initialized with a velocity to drift across the surface.
 */
export default class RipplePulse extends MagneticEvent {
    constructor(opts = {}) {
        super({
            position: opts.position ?? { x: 0, z: 0 },
            velocity: opts.velocity ?? { x: 0, z: 0 },
            strength: opts.strength ?? 0.8,
            radius: opts.radius ?? 0.3,
            falloff: opts.falloff ?? 1.0,
            lifetime: opts.lifetime ?? 1.2
        });
    }
}

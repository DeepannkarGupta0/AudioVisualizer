/**
 * MagneticEvent (Base Class)
 * 
 * Represents a transient injection of energy into the simulation.
 * Designed to be extended by specific event types (CentralPulse, RipplePulse, etc.)
 * so that behavior is never hardcoded.
 */
export default class MagneticEvent {
    /**
     * @param {Object} opts
     * @param {{x: number, z: number}} opts.position World position
     * @param {{x: number, z: number}} [opts.velocity={x:0, z:0}] World drift velocity
     * @param {number} opts.strength Peak amplitude of the event
     * @param {number} opts.radius Spread of the event (Gaussian sigma)
     * @param {number} [opts.falloff=1.0] Shape of the attenuation profile
     * @param {number} opts.lifetime Total lifetime in seconds
     */
    constructor({ 
        position = { x: 0, z: 0 }, 
        velocity = { x: 0, z: 0 },
        strength = 1.0, 
        radius = 0.5, 
        falloff = 1.0,
        lifetime = 1.0 
    } = {}) {
        this.position = { ...position };
        this.velocity = { ...velocity };
        this.strength = strength;
        this.radius = radius;
        this.falloff = falloff;
        this.lifetime = lifetime;
        
        this.age = 0;
        this.decay = 0; // 0.0 (new) to 1.0 (dead)
    }

    /**
     * Advance the event's lifecycle.
     * Can be overridden by subclasses for non-linear movement or decay.
     * @param {number} dt Delta time in seconds
     */
    update(dt) {
        // Drift position based on velocity
        this.position.x += this.velocity.x * dt;
        this.position.z += this.velocity.z * dt;

        // Advance age
        this.age += dt;
        
        // Calculate linear decay progress
        if (this.lifetime > 0) {
            this.decay = Math.min(1.0, this.age / this.lifetime);
        } else {
            this.decay = 1.0;
        }
    }

    /**
     * Check if the event has exceeded its intended lifetime.
     * @returns {boolean}
     */
    isDead() {
        return this.age >= this.lifetime;
    }

    /**
     * Get the current effective strength of the event (fades out as it decays).
     * Subclasses may override this to implement easing curves (e.g., cubic-in-out).
     * @returns {number}
     */
    getCurrentStrength() {
        return this.strength * (1.0 - this.decay);
    }
}

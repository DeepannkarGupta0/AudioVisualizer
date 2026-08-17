/**
 * Ripple — Parametric Data Class for an expanding concentric wave.
 * 
 * Generates an analytical Gaussian ring that expands over time.
 */
export default class Ripple {
    /**
     * @param {Object} opts
     * @param {{x: number, z: number}} opts.origin Center of the ripple
     * @param {number} opts.energy Peak amplitude of the wave
     * @param {number} opts.speed Expansion speed in meters per second
     * @param {number} opts.decay Energy lost per second
     * @param {number} [opts.thickness=0.15] Width of the wave crest (Gaussian sigma)
     */
    constructor({ origin = { x: 0, z: 0 }, energy = 1.0, speed = 1.0, decay = 0.5, thickness = 0.15 } = {}) {
        this.origin = { ...origin };
        this.energy = energy;
        this.speed = speed;
        this.decay = decay;
        
        // Initial radius starts slightly negative or zero so the crest emerges cleanly
        this.radius = 0.0;
        
        // Pre-compute 1 / (2 * sigma^2) for the Gaussian function
        this._sigma_inv2 = 1.0 / (2.0 * thickness * thickness);
    }

    /**
     * Advance the parametric state of the ripple.
     * @param {number} dt Delta time in seconds
     */
    update(dt) {
        this.radius += this.speed * dt;
        this.energy -= this.decay * dt;
    }

    /**
     * @returns {boolean} True if the wave has fully dissipated.
     */
    isDead() {
        return this.energy <= 0.0;
    }

    /**
     * Analytically compute the wave's height at a specific world coordinate.
     * Incorporates spatial decay (1/r) to simulate conservation of energy 
     * as the ring expands.
     * 
     * @param {number} x World X
     * @param {number} z World Z
     * @returns {number} Energy contribution at this point
     */
    sample(x, z) {
        // Distance from point to the origin of the ripple
        const dx = x - this.origin.x;
        const dz = z - this.origin.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        
        // Distance from the point to the expanding crest of the wave
        const distToCrest = dist - this.radius;
        
        // Spatial decay (prevent divide by zero at origin)
        // As radius grows, the energy spreads out along the circumference
        const spatialDecay = 1.0 / (1.0 + this.radius);

        // Evaluate Mexican Hat wavelet (second derivative of Gaussian).
        // This guarantees a positive crest followed by a negative trough,
        // which simulates true volume-conserving fluid displacement.
        const xSq = distToCrest * distToCrest;
        const normalizedSq = xSq * 2.0 * this._sigma_inv2; // x^2 / thickness^2
        
        return this.energy * spatialDecay * (1.0 - normalizedSq) * Math.exp(-normalizedSq * 0.5);
    }
}

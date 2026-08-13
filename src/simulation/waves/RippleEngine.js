import Ripple from './Ripple.js';

/**
 * RippleEngine — Analytical Parametric Wave Engine
 * 
 * Replaces the old grid-based wave equation integrator.
 * Manages expanding parametric `Ripple` objects and evaluates them
 * mathematically via superposition to achieve perfectly smooth wave merging.
 */
export default class RippleEngine {
    constructor() {
        /** @type {Set<Ripple>} Collection of active parametric ripples */
        this._ripples = new Set();
        
        this.debugSpawnTimer = 0;
    }

    /**
     * Factory method to inject a new ripple into the field.
     * @param {Object} opts Ripple configuration options
     */
    spawnRipple(opts) {
        const ripple = new Ripple(opts);
        this._ripples.add(ripple);
        return ripple;
    }

    /**
     * Advance all ripples and cull dead ones.
     * @param {number} dt Delta time in seconds
     */
    update(dt) {
        const dead = [];
        
        for (const ripple of this._ripples) {
            ripple.update(dt);
            if (ripple.isDead()) {
                dead.push(ripple);
            }
        }
        
        for (const r of dead) {
            this._ripples.delete(r);
        }
    }

    /**
     * Analytically sample the combined wave field at a point.
     * Mathematically guarantees perfect merging and interference.
     * 
     * @param {number} x World X
     * @param {number} z World Z
     * @returns {number} Total wave energy at this point
     */
    sample(x, z) {
        let totalEnergy = 0.0;
        
        for (const ripple of this._ripples) {
            totalEnergy += ripple.sample(x, z);
        }
        
        return totalEnergy;
    }

    /**
     * Automated debug spawner for development testing.
     * @param {number} dt 
     */
    tickDebug(dt) {
        this.debugSpawnTimer += dt;
        // Spawn a new concentric ripple every 3 seconds from the center
        if (this.debugSpawnTimer > 3.0) {
            this.debugSpawnTimer = 0;
            this.spawnRipple({
                origin: { x: 0, z: 0 },
                energy: 1.0,
                speed: 0.8,
                decay: 0.25, // takes 4 seconds to die (1.0 / 0.25)
                thickness: 0.15
            });
            console.log(`[RippleEngine] Spawned debug ripple. Active ripples: ${this._ripples.size}`);
        }
    }
}

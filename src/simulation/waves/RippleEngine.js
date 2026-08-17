import Ripple from './Ripple.js';

/**
 * RippleEngine — Analytical Parametric Wave Engine
 * 
 * Replaces the old grid-based wave equation integrator.
 * Manages expanding parametric `Ripple` objects and evaluates them
 * mathematically via superposition to achieve perfectly smooth wave merging.
 */
export default class RippleEngine {
    /**
     * @param {number} size Grid resolution (size x size)
     * @param {number} worldRadius Physical radius of the petri dish
     */
    constructor(size = 64, worldRadius = 1.85) {
        /** @type {Set<Ripple>} Collection of active parametric ripples */
        this._ripples = new Set();
        
        this.size = size;
        this.worldRadius = worldRadius;
        this.dx = (worldRadius * 2.0) / (size - 1);
        
        // Cache grid for fast physics solver lookups
        this.data = new Float32Array(this.size * this.size);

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

        // Cache all active ripples into the grid for O(1) physics lookups
        this.data.fill(0);
        if (this._ripples.size > 0) {
            for (let j = 0; j < this.size; j++) {
                const z = j * this.dx - this.worldRadius;
                const rowOffset = j * this.size;
                for (let i = 0; i < this.size; i++) {
                    const x = i * this.dx - this.worldRadius;
                    let total = 0;
                    for (const ripple of this._ripples) {
                        total += ripple.sample(x, z);
                    }
                    this.data[rowOffset + i] = total;
                }
            }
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

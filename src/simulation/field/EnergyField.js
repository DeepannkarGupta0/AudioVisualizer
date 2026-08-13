/**
 * EnergyField — Continuous Scalar Field Generator
 * 
 * Aggregates all active MagneticEvents into a single, continuous 2D scalar field.
 * Uses grid rasterization and bilinear interpolation for high-performance sampling.
 * 
 * Designed to be GPU-compatible in the future (Float32Array maps to DataTexture).
 */
export default class EnergyField {
    /**
     * @param {number} size Grid resolution (size x size)
     * @param {number} worldRadius Physical radius of the petri dish
     */
    constructor(size = 64, worldRadius = 1.85) {
        this.size = size;
        this.worldRadius = worldRadius;
        
        // The physical size of the square grid enclosing the circular dish
        this.worldSize = worldRadius * 2.0;
        
        // Distance between grid cells in world units
        this.dx = this.worldSize / (this.size - 1);
        this.invDx = 1.0 / this.dx;

        // Flat array for GPU compatibility
        this.data = new Float32Array(this.size * this.size);
    }

    /**
     * Clear the field and splat all active events into it.
     * @param {IterableIterator<import('../events/MagneticEvent.js').default>} events 
     */
    update(events) {
        // 1. Clear previous frame
        this.data.fill(0);

        // 2. Splat events
        for (const event of events) {
            const str = event.getCurrentStrength();
            if (str <= 0.001) continue;

            const ex = event.position.x;
            const ez = event.position.z;
            const r  = event.radius;
            const falloff = event.falloff;

            // Optimization: Only compute cells within a bounding box of 3*radius
            // 99% of Gaussian energy is within 3 sigma.
            const bound = r * 3.0;
            const minX = Math.max(0, Math.floor(this._worldToGrid(ex - bound)));
            const maxX = Math.min(this.size - 1, Math.ceil(this._worldToGrid(ex + bound)));
            const minZ = Math.max(0, Math.floor(this._worldToGrid(ez - bound)));
            const maxZ = Math.min(this.size - 1, Math.ceil(this._worldToGrid(ez + bound)));

            const r2_inv = 1.0 / (2.0 * r * r); // precompute variance divisor

            for (let z = minZ; z <= maxZ; z++) {
                const worldZ = this._gridToWorld(z);
                const dz = worldZ - ez;
                const dz2 = dz * dz;

                const rowOffset = z * this.size;

                for (let x = minX; x <= maxX; x++) {
                    const worldX = this._gridToWorld(x);
                    const dx = worldX - ex;
                    
                    const distSq = dx * dx + dz2;
                    
                    // Radial Basis Function (Gaussian)
                    // C = strength * exp(-dist^2 / (2 * radius^2))
                    let contribution = str * Math.exp(-distSq * r2_inv);
                    
                    // Apply falloff modifier (if falloff != 1.0, it shapes the curve)
                    if (falloff !== 1.0) {
                        contribution = Math.pow(contribution, falloff);
                    }

                    // Additive blending (superposition)
                    this.data[rowOffset + x] += contribution;
                }
            }
        }
    }

    /**
     * Sample the continuous field at a world coordinate using bilinear interpolation.
     * 
     * @param {number} x World X
     * @param {number} z World Z
     * @returns {number} Interpolated scalar energy value
     */
    sample(x, z) {
        // Convert world to continuous grid coordinates
        const gx = this._worldToGrid(x);
        const gz = this._worldToGrid(z);

        // Clamp to grid boundaries
        if (gx < 0 || gx >= this.size - 1 || gz < 0 || gz >= this.size - 1) {
            return 0; // outside bounds
        }

        // Integer cell indices
        const i = Math.floor(gx);
        const j = Math.floor(gz);

        // Fractional remainders for interpolation
        const u = gx - i;
        const v = gz - j;

        // Fetch the 4 nearest neighbors
        const row1 = j * this.size;
        const row2 = (j + 1) * this.size;
        
        const g00 = this.data[row1 + i];
        const g10 = this.data[row1 + i + 1];
        const g01 = this.data[row2 + i];
        const g11 = this.data[row2 + i + 1];

        // Bilinear interpolation
        const top = g00 * (1 - u) + g10 * u;
        const bot = g01 * (1 - u) + g11 * u;
        return top * (1 - v) + bot * v;
    }

    // ── Coordinate Helpers ──────────────────────────────────────────────────

    _worldToGrid(wx) {
        // Map from [-worldRadius, +worldRadius] to [0, size-1]
        return (wx + this.worldRadius) * this.invDx;
    }

    _gridToWorld(gx) {
        return gx * this.dx - this.worldRadius;
    }
}

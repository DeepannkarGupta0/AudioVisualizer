/**
 * SurfaceSampler — Read-Only Bridge to the Simulation Layer
 * 
 * Provides a unified API for the renderer (or future shaders) to interrogate
 * the simulation state at any continuous point in space. Calculates analytical
 * derivatives (gradient, curvature) on the fly using finite differences.
 */
export default class SurfaceSampler {
    /**
     * @param {import('../surface/PressureSolver.js').default} pressureSolver 
     * @param {import('../field/EnergyField.js').default} energyField 
     * @param {import('../waves/RippleEngine.js').default} rippleEngine 
     */
    constructor(pressureSolver, energyField, rippleEngine) {
        this.pressureSolver = pressureSolver;
        this.energyField = energyField;
        this.rippleEngine = rippleEngine;

        // Epsilon for finite difference calculations
        this.eps = 0.05;
        this.inv2Eps = 1.0 / (2.0 * this.eps);
        this.invEps2 = 1.0 / (this.eps * this.eps);
    }

    /**
     * Comprehensive sample of the field at a specific world coordinate.
     * 
     * @param {{x: number, z: number}} position 
     * @returns {Object} Rich surface data
     */
    sample(position) {
        const { x, z } = position;
        const e = this.eps;

        // 1. Height & Energy
        const height = this.pressureSolver.sample(x, z);
        const energy = this.energyField.sample(x, z) + this.rippleEngine.sample(x, z);

        // 2. Sample neighbors for finite differences
        const hL = this.pressureSolver.sample(x - e, z);
        const hR = this.pressureSolver.sample(x + e, z);
        const hU = this.pressureSolver.sample(x, z - e);
        const hD = this.pressureSolver.sample(x, z + e);

        // 3. Gradient (Slope) -> Central difference
        const gradient = {
            x: (hR - hL) * this.inv2Eps,
            z: (hD - hU) * this.inv2Eps
        };

        // 4. Curvature (Laplacian) -> How pointy the surface is
        const curvature = (hR + hL + hU + hD - 4.0 * height) * this.invEps2;

        // 5. Cluster Strength
        // Approximate by sampling the static energy field (which represents raw source density)
        // Ignoring ripples, as ripples pass through clusters but don't define them.
        const clusterStrength = this.energyField.sample(x, z);

        return {
            height,
            energy,
            gradient,
            curvature,
            clusterStrength
        };
    }
}

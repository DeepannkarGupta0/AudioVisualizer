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
     * @param {import('../formation/FormationSolver.js').default} formationSolver 
     */
    constructor(pressureSolver, energyField, rippleEngine, formationSolver) {
        this.pressureSolver = pressureSolver;
        this.energyField = energyField;
        this.rippleEngine = rippleEngine;
        this.formationSolver = formationSolver;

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
        // Base fluid height (removed to prevent "mountain" effect) + distinct spike formations
        const basePressure = this.pressureSolver.sample(x, z) * 0.3;
        const spikeHeight = this.formationSolver ? this.formationSolver.sample(x, z).height : 0;
        
        // Add clean surface ripples directly to geometry, bypassing the slow physics solver
        const rippleHeight = this.rippleEngine ? this.rippleEngine.sample(x, z) * 1.5 : 0;
        
        // Phase D: basePressure is excluded from rendering height. 
        // We only render local formations and ripples on a flat base.
        const height = spikeHeight + rippleHeight;
        
        // Wait, RippleEngine was cached in PressureSolver in previous step.
        // Let's keep the energy sample simple.
        const energy = this.energyField.sample(x, z);

        // 2. Sample neighbors for finite differences (using only base pressure for smooth normals)
        const hL = this.pressureSolver.sample(x - e, z) * 0.3;
        const hR = this.pressureSolver.sample(x + e, z) * 0.3;
        const hU = this.pressureSolver.sample(x, z - e) * 0.3;
        const hD = this.pressureSolver.sample(x, z + e) * 0.3;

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

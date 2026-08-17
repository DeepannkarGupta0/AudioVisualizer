/**
 * PressureSolver — Deterministic Magnetic Pressure Physics Solver
 * 
 * Transforms raw energy from the EnergyField and RippleEngine into a stable,
 * pressure-based fluid surface. By modelling fluid pressure directly rather than
 * elastic momentum, it prevents rubber-band ringing and generates crisp,
 * advection-like flow.
 * 
 * Pressure becomes the primary state. Height is purely a derived property.
 */
export default class PressureSolver {
    /**
     * @param {number} size Grid resolution (size x size)
     * @param {number} worldRadius Physical radius of the petri dish
     */
    constructor(size = 64, worldRadius = 1.85) {
        this.size = size;
        this.worldRadius = worldRadius;
        this.worldSize = worldRadius * 2.0;

        this.dx = this.worldSize / (this.size - 1);
        this.invDx = 1.0 / this.dx;

        const cellCount = this.size * this.size;

        // Physics state arrays
        this.pressure = new Float32Array(cellCount).fill(0);
        this.velocity = new Float32Array(cellCount).fill(0);
        this.tempPressure = new Float32Array(cellCount).fill(0);

        // Wave Equation Constants
        // Tuning guide:
        //   equilibrium pressure = (attractionRate * magField) / gravity
        //   A bass pulse magField ~1.0 should give equilibrium pressure ~3-4 max.
        //   After the pulse dies, gravity + damping must pull it back to zero quickly.
        this.attractionRate = 60.0; // Magnetic pull strength — keep moderate so spikes CAN fall
        this.gravity = 18.0;        // Restoring force — must dominate when magField is near zero
        this.tension = 6.0;         // Wave propagation / surface tension
        this.damping = 5.5;         // Friction — higher = faster collapse back to rest

        this.heightScale = 1.0;     // Multiplier mapping pressure to derived geometric height
    }

    /**
     * Integrate wave equation physics.
     * 
     * @param {number} dt Delta time in seconds
     * @param {import('../field/EnergyField.js').default} energyField
     * @param {import('../waves/RippleEngine.js').default} rippleEngine
     * @param {Object} magneticWorld Base magnetic configuration
     */
    update(dt, energyField, rippleEngine, magneticWorld) {
        // Clamp dt to prevent numerical explosion during lag spikes
        const safeDt = Math.min(dt, 0.05);

        const centralMagnet = magneticWorld.centralMagnet;
        const pressureRing = magneticWorld.pressureRing;

        const centralStr = centralMagnet.getCurrentStrength();
        const centralRad2 = 1.0 / (2.0 * centralMagnet.radius * centralMagnet.radius);

        const ringStr = pressureRing.getCurrentStrength();
        const ringRadius = pressureRing.ringRadius;
        const ringInv2 = pressureRing._sigma_inv2;

        const size = this.size;

        // Multi-substep for mathematical stability of the discrete wave equation
        const substeps = 4;
        const simDt = safeDt / substeps;

        for (let s = 0; s < substeps; s++) {
            for (let j = 0; j < size; j++) {
                const worldZ = this._gridToWorld(j);
                const rowOffset = j * size;
                const z2 = worldZ * worldZ;

                for (let i = 0; i < size; i++) {
                    const worldX = this._gridToWorld(i);
                    const idx = rowOffset + i;
                    const x2 = worldX * worldX;

                    const distSq = x2 + z2;
                    const dist = Math.sqrt(distSq);

                    // 1. Magnetic Field (The Attractor)
                    let magField = centralStr * Math.exp(-distSq * centralRad2);
                    const distToRing = dist - ringRadius;
                    magField += ringStr * Math.exp(-(distToRing * distToRing) * ringInv2);
                    magField += energyField.data[idx];

                    // (RippleEngine has been decoupled from the slow physics solver)

                    // 2. Compute Laplacian (Surface Tension / Wave Propagation)
                    let laplacian = 0;
                    let count = 0;

                    if (i > 0) { laplacian += this.pressure[idx - 1]; count++; }
                    if (i < size - 1) { laplacian += this.pressure[idx + 1]; count++; }
                    if (j > 0) { laplacian += this.pressure[idx - size]; count++; }
                    if (j < size - 1) { laplacian += this.pressure[idx + size]; count++; }

                    // Neumann boundary condition (reflecting boundaries)
                    laplacian -= count * this.pressure[idx];

                    // 3. Calculate Forces
                    const forceMag = magField * this.attractionRate;
                    const forceGrav = -this.pressure[idx] * this.gravity;
                    const forceTension = laplacian * this.tension;
                    const forceDamp = -this.velocity[idx] * this.damping;

                    // Net acceleration
                    const acceleration = forceMag + forceGrav + forceTension + forceDamp;

                    // 4. Integrate Momentum (Semi-Implicit Euler)
                    this.velocity[idx] += acceleration * simDt;
                    this.tempPressure[idx] = this.pressure[idx] + this.velocity[idx] * simDt;

                    // Fluid cannot have negative volume/pressure
                    if (this.tempPressure[idx] < 0) {
                        this.tempPressure[idx] = 0;
                        if (this.velocity[idx] < 0) {
                            this.velocity[idx] = 0; // Kill downward momentum if it hits the floor
                        }
                    }
                }
            }
            // Swap buffers for next substep
            const temp = this.pressure;
            this.pressure = this.tempPressure;
            this.tempPressure = temp;
        }
    }

    /**
     * Sample the continuous surface height at a world coordinate.
     * Height is a derived property mapped from the pressure field.
     * Uses bilinear interpolation over the physical grid.
     * 
     * @param {number} x World X
     * @param {number} z World Z
     * @returns {number} Interpolated surface height
     */
    sample(x, z) {
        const gx = this._worldToGrid(x);
        const gz = this._worldToGrid(z);

        if (gx < 0 || gx >= this.size - 1 || gz < 0 || gz >= this.size - 1) {
            return 0;
        }

        const i = Math.floor(gx);
        const j = Math.floor(gz);
        const u = gx - i;
        const v = gz - j;

        const row1 = j * this.size;
        const row2 = (j + 1) * this.size;

        const p00 = this.pressure[row1 + i];
        const p10 = this.pressure[row1 + i + 1];
        const p01 = this.pressure[row2 + i];
        const p11 = this.pressure[row2 + i + 1];

        const top = p00 * (1 - u) + p10 * u;
        const bot = p01 * (1 - u) + p11 * u;

        const interpolatedPressure = top * (1 - v) + bot * v;

        // Height is purely derived from pressure
        return interpolatedPressure * this.heightScale;
    }

    // ── Coordinate Helpers ──────────────────────────────────────────────────

    _worldToGrid(wx) {
        return (wx + this.worldRadius) * this.invDx;
    }

    _gridToWorld(gx) {
        return gx * this.dx - this.worldRadius;
    }
}

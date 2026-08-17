import * as THREE from 'three';

/**
 * SpikeRenderer — pure InstancedMesh renderer.
 *
 * Responsibilities:
 *   - Build the hex-grid geometry and material once.
 *   - Every frame: for each spike read sampler.sample(position) → scale Y.
 *
 * Zero simulation logic.
 * Zero audio logic.
 * Zero neighbor calculations.
 */
export default class SpikeRenderer extends THREE.InstancedMesh {
    /**
     * @param {object} opts
     * @param {number} [opts.count=2000]       - Number of spikes
     * @param {number} [opts.dishRadius=1.85]  - World radius of the petri dish
     * @param {number} [opts.baseY=0.08]       - Y position of the dish floor
     */
    constructor({ count = 2000, dishRadius = 1.85, baseY = 0.08 } = {}) {
        // ── 1. Generate hexagonal grid positions ──────────────────────────────
        const positions = SpikeRenderer._buildHexGrid(count, dishRadius, baseY);

        // ── 2. Geometry ───────────────────────────────────────────────────────
        // Recover spacing 'd' — approximate from the point density
        const area = Math.PI * dishRadius * dishRadius;
        // Hex grid cell area = (√3/2) * d²  →  d = sqrt(2A/(√3*N))
        const d = Math.sqrt((2 * area) / (Math.sqrt(3) * positions.length));

        // Increase base radius to create overlap and clustering.
        // A radius > d ensures adjacent spikes merge bases.
        const spikeRadius = d * 1.25;
        const spikeHeight = 0.18; // base unit height — scaled by pressure each frame

        // Use a Cone-like base with a slightly rounded/blunt tip for a "mountain" look
        const tipRadius = spikeRadius * 0.12; // not perfectly pointy
        const radialSegments = 16;
        const heightSegments = 12;
        const geometry = new THREE.CylinderGeometry(
            tipRadius, 
            spikeRadius, 
            spikeHeight, 
            radialSegments, 
            heightSegments,
            false // not open ended
        );
        // Translate origin to base so Y scale grows upward
        geometry.translate(0, spikeHeight / 2, 0);

        // Deform into a mountain shape instead of a sharp trumpet
        const posAttribute = geometry.attributes.position;
        for (let i = 0; i < posAttribute.count; i++) {
            const y = posAttribute.getY(i);
            const ny = y / spikeHeight; // normalized height: 0 (base) to 1 (tip)
            
            if (ny > 0.0 && ny < 1.0) {
                // CylinderGeometry provides a linear cone profile.
                // We want a mountain-like profile: a flared base that smooths into a peak.
                // An ease-in-out or cosine curve works well for natural mountains.
                const currentRadius = spikeRadius - ny * (spikeRadius - tipRadius);
                const targetRadius = tipRadius + (spikeRadius - tipRadius) * (0.5 + 0.5 * Math.cos(ny * Math.PI));
                
                const factor = targetRadius / currentRadius;
                
                const x = posAttribute.getX(i);
                const z = posAttribute.getZ(i);
                
                posAttribute.setX(i, x * factor);
                posAttribute.setZ(i, z * factor);
            }
        }
        // Recompute normals for the new curved surface so lighting is accurate
        geometry.computeVertexNormals();

        // ── 3. Material — premium black chrome ────────────────────────────────
        const material = new THREE.MeshPhysicalMaterial({
            color: 0x000000,
            metalness: 1.0,
            roughness: 0.08,
            clearcoat: 1.0,
            clearcoatRoughness: 0.02,
            envMapIntensity: 1.5,
        });

        // ── 4. InstancedMesh ──────────────────────────────────────────────────
        super(geometry, material, positions.length);
        this.castShadow    = true;
        this.receiveShadow = true;

        // Store base positions for matrix rebuild
        this._positions = positions;
        this._dummy     = new THREE.Object3D();

        // Set identity matrices for all instances at rest (height=1.0)
        const dummy = this._dummy;
        for (let i = 0; i < positions.length; i++) {
            dummy.position.copy(positions[i]);
            
            // Fix C: Give spikes a small random initial lean at spawn to break the grid pattern
            dummy.rotation.set(
                (Math.random() - 0.5) * 0.06,
                0,
                (Math.random() - 0.5) * 0.06
            );
            
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            this.setMatrixAt(i, dummy.matrix);
        }
        this.instanceMatrix.needsUpdate = true;
    }

    /**
     * Rebuild instance matrices from SurfaceSampler heights.
     * Called every frame by the Engine.
     *
     * @param {import('../simulation/sampling/SurfaceSampler.js').default} sampler
     */
    render(sampler) {
        const dummy     = this._dummy;
        const positions = this._positions;
        const count     = positions.length;

        // VISIBILITY_THRESHOLD: instances with scaledHeight below this are set to
        // zero scale (invisible). This is the ONLY culling mechanism. It does not
        // change simulation state. Raise to cull more; lower to show more.
        const VISIBILITY_THRESHOLD = 0.005;

        for (let i = 0; i < count; i++) {
            const pos  = positions[i];
            const data = sampler.sample(pos);

            // Hyperbolic height compression.
            // Formula: visual = raw / (1 + raw * k)
            // k = 0.06 → asymptote ≈ 16.7 scale units.
            // spikeHeight base = 0.18, so max visual height ≈ 3.0 world units.
            // For small pressures (<0.5) the formula is nearly linear — stays reactive.
            const k = 0.06;
            const rawHeight = Math.max(0, data.height);

            // PHASE A: No artificial minimum floor.
            // rawHeight = 0 → scaledHeight = 0 → instance is invisible.
            // Previously: Math.max(0.01, ...) forced all 2000 instances permanently visible.
            const scaledHeight = rawHeight / (1.0 + rawHeight * k);

            dummy.position.copy(pos);

            if (scaledHeight < VISIBILITY_THRESHOLD) {
                // Truly invisible: zero Y scale. No depth write, no visible artifact.
                dummy.scale.set(1, 0, 1);
            } else {
                dummy.scale.set(1, scaledHeight, 1);
            }

            dummy.updateMatrix();
            this.setMatrixAt(i, dummy.matrix);
        }

        this.instanceMatrix.needsUpdate = true;
    }


    /** Public accessor for the hex grid positions (used by SpringField constructor). */
    get positions() {
        return this._positions;
    }

    // ── Static helper ─────────────────────────────────────────────────────────
    static _buildHexGrid(numSpikes, dishRadius, baseY) {
        let bestPoints = [];
        let minD = 0.01, maxD = 0.2;

        for (let iter = 0; iter < 40; iter++) {
            const d    = (minD + maxD) / 2;
            const pts  = [];
            const rowH = d * Math.sqrt(3) / 2;
            const maxI = Math.ceil(dishRadius / rowH);

            for (let i = -maxI; i <= maxI; i++) {
                const z       = i * rowH;
                const xOffset = (Math.abs(i) % 2) * (d / 2);
                const maxJ    = Math.ceil(dishRadius / d) + 1;

                for (let j = -maxJ; j <= maxJ; j++) {
                    const x = j * d + xOffset;
                    if (x * x + z * z <= dishRadius * dishRadius) {
                        pts.push(new THREE.Vector3(x, baseY, z));
                    }
                }
            }

            if (pts.length >= numSpikes) {
                bestPoints = pts;
                minD       = d;
            } else {
                maxD       = d;
            }
        }

        // Sort by distance from center, take exactly numSpikes
        bestPoints.sort((a, b) => (a.x*a.x + a.z*a.z) - (b.x*b.x + b.z*b.z));
        return bestPoints.slice(0, numSpikes);
    }
}

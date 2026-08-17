/**
 * FormationSolver — Translates continuous pressure into discrete spike formations.
 *
 * Implements the Rosensweig instability mathematically.
 * Instead of lifting the whole fluid into a mountain, it spawns discrete "Spike Nodes"
 * in high-pressure regions. These nodes represent dominant and supporting ferrofluid spikes.
 *
 * PHASE C: Local maxima detection with Non-Maximum Suppression (NMS).
 * Solves the issue of NxN nodes spawning on a single pressure hill.
 */
export default class FormationSolver {
    constructor(worldRadius = 1.85) {
        this.worldRadius = worldRadius;

        /** @type {Array<{x: number, z: number, energy: number, targetEnergy: number, dominant: boolean, persistenceTimer: number}>} */
        this.nodes = [];

        // ── Phase C: Detection Tuning ────────────────────────────────────────
        this.candidateThreshold = 0.3;   // minimum pressure to be a formation candidate
        this.mergeRadius        = 0.5;   // world units: peaks closer than this → same formation
        this.trackingRadius     = 0.4;   // world units: formation "owns" peaks within this
        this.N_MAX              = 12;    // safety cap — simulation decides actual count

        // ── Phase C: Tracking & Classification Tuning ────────────────────────
        this.nodeAttack     = 12.0;      // how fast a formation grows
        this.nodeDecay      = 6.0;       // how fast a formation collapses
        this.deadThreshold  = 0.02;      // remove formation below this energy
        this.dominantCount  = 3;         // top N formations are "dominant"
        this.persistenceTime = 0.1;      // seconds a node persists without a peak before decay

        // ── Phase C: Visual Radii (Tuned in Phase D) ─────────────────────────
        this.dominantSigma = 0.21;       // world units — broad dominant peak base
        this.supportSigma  = 0.11;       // world units — narrower support peaks

        // ── Phase B: diagnostic state (does not affect simulation) ───────────
        this._debugEnabled     = false;
        this._debugTimer       = 0;
        this._debugLogInterval = 5.0; // seconds between auto-logs when debug is on
    }

    // ── Simulation Update ────────────────────────────────────────────────────

    /**
     * Advance the formation solver by one frame.
     * @param {number} dt Delta time in seconds
     * @param {import('../surface/PressureSolver.js').default} pressureSolver
     */
    update(dt, pressureSolver) {
        // Step 1 — Local Maxima Scan
        const size = pressureSolver.size;
        const pressure = pressureSolver.pressure;
        const candidates = [];

        // Scan internal cells for 8-connected local maxima
        for (let j = 1; j < size - 1; j++) {
            for (let i = 1; i < size - 1; i++) {
                const idx = j * size + i;
                const p = pressure[idx];
                
                if (p < this.candidateThreshold) continue;

                if (
                    p > pressure[idx - 1] &&
                    p > pressure[idx + 1] &&
                    p > pressure[idx - size] &&
                    p > pressure[idx + size] &&
                    p > pressure[idx - size - 1] &&
                    p > pressure[idx - size + 1] &&
                    p > pressure[idx + size - 1] &&
                    p > pressure[idx + size + 1]
                ) {
                    candidates.push({
                        x: pressureSolver._gridToWorld(i),
                        z: pressureSolver._gridToWorld(j),
                        p: p
                    });
                }
            }
        }

        // Step 2 — Non-Maximum Suppression (NMS)
        candidates.sort((a, b) => b.p - a.p);
        const acceptedPeaks = [];

        for (const candidate of candidates) {
            let tooClose = false;
            for (const peak of acceptedPeaks) {
                const dx = candidate.x - peak.x;
                const dz = candidate.z - peak.z;
                if (dx * dx + dz * dz < this.mergeRadius * this.mergeRadius) {
                    tooClose = true;
                    break;
                }
            }
            if (!tooClose) {
                acceptedPeaks.push(candidate);
                if (acceptedPeaks.length >= this.N_MAX) break;
            }
        }

        // Step 3 — Formation Tracking (Pool Update)
        for (const node of this.nodes) {
            node._updated = false;
        }

        for (const peak of acceptedPeaks) {
            let closestNode = null;
            let minDistSq = this.trackingRadius * this.trackingRadius;

            for (const node of this.nodes) {
                const dx = peak.x - node.x;
                const dz = peak.z - node.z;
                const distSq = dx * dx + dz * dz;
                if (distSq < minDistSq) {
                    minDistSq = distSq;
                    closestNode = node;
                }
            }

            if (closestNode) {
                closestNode.targetEnergy = peak.p;
                // Move node towards peak smoothly for stability
                closestNode.x += (peak.x - closestNode.x) * 10.0 * dt;
                closestNode.z += (peak.z - closestNode.z) * 10.0 * dt;
                closestNode.persistenceTimer = this.persistenceTime;
                closestNode._updated = true;
            } else {
                this.nodes.push({
                    x: peak.x,
                    z: peak.z,
                    energy: 0,
                    targetEnergy: peak.p,
                    dominant: false,
                    persistenceTimer: this.persistenceTime,
                    _updated: true
                });
            }
        }

        // Step 4 — Update Energies and Cull
        for (let i = this.nodes.length - 1; i >= 0; i--) {
            const node = this.nodes[i];

            if (!node._updated) {
                node.persistenceTimer -= dt;
                if (node.persistenceTimer <= 0) {
                    node.targetEnergy = 0; // begin decay
                }
            }

            if (node.targetEnergy > node.energy) {
                node.energy += (node.targetEnergy - node.energy) * this.nodeAttack * dt;
            } else {
                node.energy += (node.targetEnergy - node.energy) * this.nodeDecay * dt;
            }

            if (node.energy < this.deadThreshold && node.targetEnergy === 0) {
                this.nodes.splice(i, 1);
            }
        }

        // Step 5 — Classification
        this.nodes.sort((a, b) => b.energy - a.energy);
        for (let i = 0; i < this.nodes.length; i++) {
            this.nodes[i].dominant = (i < this.dominantCount);
        }

        // Phase B: emit throttled auto-log when debug mode is on
        if (this._debugEnabled) {
            this._debugTimer += dt;
            if (this._debugTimer >= this._debugLogInterval) {
                this._debugTimer = 0;
                this._logDebugState();
            }
        }
    }

    // ── Sampling API ─────────────────────────────────────────────────────────

    /**
     * Evaluate the combined formation height at a world coordinate.
     * Called by SurfaceSampler every frame per spike position.
     *
     * @param {number} x World X
     * @param {number} z World Z
     * @returns {{ height: number }}
     */
    sample(x, z) {
        let totalHeight = 0;

        for (const node of this.nodes) {
            const dx     = node.x - x;
            const dz     = node.z - z;
            const distSq = dx * dx + dz * dz;
            const sigma  = node.dominant ? this.dominantSigma : this.supportSigma;

            // Cut off Gaussian computation early if far away
            if (distSq < 9 * sigma * sigma) {
                totalHeight += node.energy * Math.exp(-distSq / (2 * sigma * sigma));
            }
        }

        return { height: totalHeight };
    }

    // ── Phase B: Read-Only Diagnostics ───────────────────────────────────────

    /**
     * Toggle formation debug logging on/off.
     * When enabled, logs full node state every _debugLogInterval seconds.
     * Toggled by pressing 'F' in BehaviourEngine.
     */
    toggleDebug() {
        this._debugEnabled = !this._debugEnabled;
        this._debugTimer   = this._debugLogInterval; // fire immediately on enable
        console.log(`[FormationSolver] Debug ${this._debugEnabled ? 'ENABLED — logging every 5s' : 'DISABLED'}`);
        if (this._debugEnabled) this._logDebugState();
    }

    /**
     * Read-only snapshot of the current formation state.
     * Does NOT modify any simulation data.
     *
     * @returns {{ count: number, maxEnergy: number, nodes: Array }}
     */
    getDebugInfo() {
        const sorted = this.nodes
            .slice()
            .sort((a, b) => b.energy - a.energy);

        return {
            count:     this.nodes.length,
            maxEnergy: sorted.length > 0 ? sorted[0].energy : 0,
            nodes:     sorted.map(n => ({
                x:            +n.x.toFixed(3),
                z:            +n.z.toFixed(3),
                energy:       +n.energy.toFixed(3),
                targetEnergy: +n.targetEnergy.toFixed(3),
                dominant:     n.dominant
            }))
        };
    }

    /** Internal: emit one structured diagnostic snapshot to the console. */
    _logDebugState() {
        const info = this.getDebugInfo();
        console.group(
            `[FormationSolver] DIAGNOSTIC  count=${info.count}  maxEnergy=${info.maxEnergy.toFixed(3)}`
        );
        if (info.nodes.length === 0) {
            console.log('  (no active nodes)');
        } else {
            info.nodes.forEach((n, idx) => {
                console.log(
                    `  [${idx}]  x=${n.x}  z=${n.z}  ` +
                    `energy=${n.energy}  target=${n.targetEnergy}  ${n.dominant ? 'DOMINANT' : 'SUPPORT'}`
                );
            });
        }
        console.groupEnd();
    }
}

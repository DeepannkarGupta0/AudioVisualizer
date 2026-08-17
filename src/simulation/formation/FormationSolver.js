/**
 * FormationSolver — Translates continuous pressure into discrete spike formations.
 * 
 * Implements the Rosensweig instability mathematically. 
 * Instead of lifting the whole fluid into a mountain, it spawns discrete "Spike Nodes" 
 * in high-pressure regions. These nodes represent dominant and supporting ferrofluid spikes.
 */
export default class FormationSolver {
    constructor(worldRadius = 1.85) {
        this.worldRadius = worldRadius;
        
        /** @type {Array<{x: number, z: number, energy: number, targetEnergy: number}>} */
        this.nodes = [];
        
        // Tuning
        this.spawnThreshold = 0.7; // Pressure required to spawn a dominant spike
        this.killThreshold = 0.15; // Pressure at which a spike collapses
        this.minSpacing = 0.25;    // Minimum distance between spikes
        this.nodeAttack = 15.0;    // How fast a spike grows
        this.nodeDecay = 8.0;      // How fast a spike collapses
    }

    /**
     * @param {number} dt Delta time in seconds
     * @param {import('../surface/PressureSolver.js').default} pressureSolver
     */
    update(dt, pressureSolver) {
        // 1. Scan the pressure grid to spawn new nodes
        const size = pressureSolver.size;
        // Step by 2 to save performance, we don't need pixel-perfect spawning
        for (let j = 2; j < size - 2; j += 2) {
            for (let i = 2; i < size - 2; i += 2) {
                const idx = j * size + i;
                const p = pressureSolver.pressure[idx];
                
                if (p > this.spawnThreshold) {
                    const x = pressureSolver._gridToWorld(i);
                    const z = pressureSolver._gridToWorld(j);
                    
                    // Check if there is already a node too close
                    let tooClose = false;
                    for (const node of this.nodes) {
                        const dx = node.x - x;
                        const dz = node.z - z;
                        if (dx * dx + dz * dz < this.minSpacing * this.minSpacing) {
                            tooClose = true;
                            // Feed energy to the existing node instead
                            node.targetEnergy = Math.max(node.targetEnergy, p);
                            break;
                        }
                    }
                    
                    if (!tooClose) {
                        // Spawn a new distinct spike formation
                        this.nodes.push({
                            x, z,
                            energy: 0,
                            targetEnergy: p
                        });
                    }
                }
            }
        }

        // 2. Update existing nodes and cull dead ones
        for (let i = this.nodes.length - 1; i >= 0; i--) {
            const node = this.nodes[i];
            
            // Sample local pressure to see if it should stay alive
            const localPressure = pressureSolver.sample(node.x, node.z);
            
            if (localPressure < this.killThreshold) {
                node.targetEnergy = 0; // Begin collapse
            } else {
                node.targetEnergy = localPressure;
            }
            
            // Integrate height
            if (node.targetEnergy > node.energy) {
                node.energy += (node.targetEnergy - node.energy) * this.nodeAttack * dt;
            } else {
                node.energy += (node.targetEnergy - node.energy) * this.nodeDecay * dt;
            }
            
            // Remove if collapsed
            if (node.energy < 0.05 && node.targetEnergy === 0) {
                this.nodes.splice(i, 1);
            }
        }
    }

    /**
     * Evaluate the height of the spike formations at a specific world coordinate.
     * Called by SurfaceSampler.
     */
    sample(x, z) {
        let totalHeight = 0;
        
        // Sum the Gaussian influence of all nearby active spike nodes
        for (const node of this.nodes) {
            const dx = node.x - x;
            const dz = node.z - z;
            const distSq = dx * dx + dz * dz;
            
            // Sharp Gaussian peak (radius ~0.15)
            if (distSq < 0.1) {
                totalHeight += node.energy * Math.exp(-distSq * 60.0);
            }
        }
        
        return { height: totalHeight };
    }
}

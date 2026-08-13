import CentralMagnet from '../events/types/CentralMagnet.js';
import PressureRing from '../events/types/PressureRing.js';

/**
 * MagneticWorld — Single Source of Truth for Simulation State (V2)
 *
 * Responsibilities:
 * - Owns simulation time and global energy state.
 * - Owns the collections of active events and ripples.
 * - Owns the persistent baseline magnetic structures (Central Magnet, Pressure Ring).
 * - Exposes a clean, read-only API for rendering and sampling systems.
 */
export default class MagneticWorld {
    constructor() {
        // ── Global State ──────────────────────────────────────────────────
        this._time = 0;
        this._globalEnergy = 0.0;

        // ── Active Collections ─────────────────────────────────────────────
        /** @type {Set<import('../events/MagneticEvent.js').default>} Transient magnetic events. */
        this._events = new Set();

        /** @type {Set<import('../waves/RippleEngine.js').default>} Active wave ripples. */
        this._ripples = new Set();

        // ── Persistent Magnetic Field State ────────────────────────────────
        // Replaces the old procedural baseStrength with explicit physical magnets
        this.centralMagnet = new CentralMagnet({
            baseStrength: 0.0,
            radius: 0.25
        });

        this.pressureRing = new PressureRing({
            baseStrength: 0.05,
            ringRadius: 1.7,
            thickness: 0.3
        });
    }

    // ── Update Loop ────────────────────────────────────────────────────────

    /**
     * Advance the simulation clock and persistent structures.
     * @param {number} dt Delta time in seconds
     */
    update(dt) {
        this._time += dt;
        
        // Update persistent structures
        this.centralMagnet.update(dt);
        this.pressureRing.update(dt);
    }

    // ── State Injection API ────────────────────────────────────────────────

    addEvent(event) { this._events.add(event); }
    removeEvent(event) { this._events.delete(event); }
    addRipple(ripple) { this._ripples.add(ripple); }
    setGlobalEnergy(energy) { this._globalEnergy = Math.max(0, energy); }

    // ── Read-Only Accessors ────────────────────────────────────────────────

    get time() { return this._time; }
    get globalEnergy() { return this._globalEnergy; }
    get events() { return this._events.values(); }
    get ripples() { return this._ripples.values(); }
}

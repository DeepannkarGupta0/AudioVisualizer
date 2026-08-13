import MagneticEvent from './MagneticEvent.js';
import CentralPulse from './types/CentralPulse.js';
import RipplePulse from './types/RipplePulse.js';
import IdlePulse from './types/IdlePulse.js';

/**
 * EventQueue — Manages the lifecycle of temporary simulation events.
 * 
 * It acts upon the MagneticWorld (the single source of truth) by creating,
 * updating, and removing events from the world's collections.
 * 
 * Remains completely independent from rendering and audio.
 */
export default class EventQueue {
    /**
     * @param {import('../world/MagneticWorld.js').default} world
     */
    constructor(world) {
        this.world = world;
        
        // Debug spawning configuration
        this.debugSpawnTimer = 0;
        this.debugSpawnInterval = 2.0; // spawn a debug event every 2 seconds
    }

    /**
     * Create a new event and inject it into the world.
     * @param {Object} opts Event options (x, z, strength, radius, duration)
     * @returns {MagneticEvent} The created event
     */
    createEvent(opts) {
        const event = new MagneticEvent(opts);
        this.world.addEvent(event);
        return event;
    }

    /**
     * Update all active events in the world and remove dead ones.
     * @param {number} dt Delta time in seconds
     */
    update(dt) {
        // We use a small array to collect dead events to avoid mutating 
        // the Set while iterating over it via the read-only iterator.
        const deadEvents = [];

        for (const event of this.world.events) {
            event.update(dt);
            if (event.isDead()) {
                deadEvents.push(event);
            }
        }

        // Cleanup
        for (const event of deadEvents) {
            this.world.removeEvent(event);
        }
    }

    /**
     * Spawns a random debug event manual trigger using the new polymorphic subclasses.
     */
    createDebugEvent() {
        const radius = 1.85; // Dish radius approx
        const r = Math.random() * radius * 0.8;
        const theta = Math.random() * Math.PI * 2;
        
        const typeRoll = Math.random();
        let event;

        if (typeRoll < 0.2) {
            // 20% chance: CentralPulse (Deep bass hit)
            event = new CentralPulse({
                strength: 1.5 + Math.random(),
                lifetime: 0.8 + Math.random() * 0.5
            });
        } else if (typeRoll < 0.7) {
            // 50% chance: RipplePulse (Moving wave)
            event = new RipplePulse({
                position: { x: Math.cos(theta) * r, z: Math.sin(theta) * r },
                velocity: { x: (Math.random() - 0.5) * 0.5, z: (Math.random() - 0.5) * 0.5 },
                strength: 0.5 + Math.random() * 0.5,
                lifetime: 1.0 + Math.random() * 1.5
            });
        } else {
            // 30% chance: IdlePulse (Ambient breathing)
            event = new IdlePulse({
                position: { x: Math.cos(theta) * r, z: Math.sin(theta) * r },
                strength: 0.1 + Math.random() * 0.1
            });
        }

        this.world.addEvent(event);
        
        console.log(`[EventQueue] Spawned ${event.constructor.name}. Active events: ${Array.from(this.world.events).length}`);
    }

    /**
     * Helper to periodically spawn debug events during development.
     * Call this inside the update loop if you want automated debug events.
     * @param {number} dt 
     */
    tickDebug(dt) {
        this.debugSpawnTimer += dt;
        if (this.debugSpawnTimer >= this.debugSpawnInterval) {
            this.debugSpawnTimer = 0;
            this.createDebugEvent();
        }
    }
}

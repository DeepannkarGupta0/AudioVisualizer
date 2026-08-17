import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

// Scene
import PetriDish from '../scene/PetriDish.js';
import Lighting from '../scene/Lighting.js';

import MagneticWorld from '../simulation/world/MagneticWorld.js';
import EventQueue from '../simulation/events/EventQueue.js';
import BehaviourEngine from '../simulation/behaviour/BehaviourEngine.js';
import SmartAudioAnalyser from '../audio/SmartAudioAnalyser.js';
import EnergyField from '../simulation/field/EnergyField.js';
import RippleEngine from '../simulation/waves/RippleEngine.js';
import PressureSolver from '../simulation/surface/PressureSolver.js';
import FormationSolver from '../simulation/formation/FormationSolver.js';
import SurfaceSampler from '../simulation/sampling/SurfaceSampler.js';

// Rendering
import SpikeRenderer from '../rendering/SpikeRenderer.js';

/**
 * Engine — pure orchestrator.
 *
 * tick() pipeline order:
 *   audio → behaviour → (clear source) → attractors → ripple → springs → render
 *
 * No simulation logic lives here.
 * No rendering logic lives here.
 *
 * Simulation pipeline:
 *   AudioAnalyser
 *     ↓  raw band energies
 *   BehaviourEngine
 *     ↓  smoothed energy, onset flags, ambient scalar
 *   AttractorSystem          ← reads BehaviourSnapshot, writes MagneticField.source
 *     ↓
 *   RippleEngine             ← integrates wave equation on MagneticField
 *     ↓
 *   MagneticField.height     ← scalar surface, sampled by SpringField
 *     ↓
 *   SpringField              ← smooths height into per-spike positions
 *     ↓
 *   SpikeRenderer            ← reads spring heights, no simulation logic
 */
export default class Engine {
    constructor(container) {
        this.container = container;

        // ── WebGL Renderer ──────────────────────────────────────────────────
        this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
        this.renderer.setSize(window.innerWidth, window.innerHeight);
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.2;
        this.renderer.shadowMap.enabled = true;
        this.renderer.shadowMap.type = THREE.PCFShadowMap;
        container.appendChild(this.renderer.domElement);

        // ── Scene ───────────────────────────────────────────────────────────
        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(0x000000);

        // Soft HDR environment map
        const pmrem = new THREE.PMREMGenerator(this.renderer);
        pmrem.compileEquirectangularShader();
        this.scene.environment = pmrem.fromScene(new RoomEnvironment()).texture;

        // ── Camera ──────────────────────────────────────────────────────────
        this.camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 100);
        this.camera.position.set(0, 3, 6);

        // ── Controls ────────────────────────────────────────────────────────
        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.05;
        this.controls.enablePan = false;
        this.controls.minDistance = 2;
        this.controls.maxDistance = 20;

        // ── Scene objects ────────────────────────────────────────────────────
        this.scene.add(new PetriDish());
        this.scene.add(new Lighting());

        // ── Simulation pipeline ──────────────────────────────────────────────

        this.magneticWorld = new MagneticWorld();
        this.eventQueue = new EventQueue(this.magneticWorld);
        this.rippleEngine = new RippleEngine(64, 1.85);
        this.behaviourEngine = new BehaviourEngine(this.eventQueue, this.magneticWorld, this.rippleEngine);
        this.audioAnalyser = new SmartAudioAnalyser(this.behaviourEngine);

        this.energyField = new EnergyField(64, 1.85);
        this.pressureSolver = new PressureSolver(64, 1.85);
        this.formationSolver = new FormationSolver(1.85);

        // ── Rendering layer ──────────────────────────────────────────────────
        this.spikeRenderer = new SpikeRenderer({ count: 2000, dishRadius: 1.85, baseY: 0.08 });
        this.scene.add(this.spikeRenderer);

        // The sampler bridges the simulation and the renderer
        this.surfaceSampler = new SurfaceSampler(
            this.pressureSolver,
            this.energyField,
            this.rippleEngine,
            this.formationSolver
        );

        // Phase B: give BehaviourEngine a read-only reference for 'F' key diagnostics
        this.behaviourEngine.setFormationSolver(this.formationSolver);


        // ── Timer ────────────────────────────────────────────────────────────
        this._lastTime = performance.now();
        this._getDelta = () => {
            const now = performance.now();
            const dt = Math.min((now - this._lastTime) / 1000, 0.05);
            this._lastTime = now;
            return dt;
        };

        // ── Events ───────────────────────────────────────────────────────────
        window.addEventListener('resize', this.onResize.bind(this));

        // ── Audio Start Overlay ──────────────────────────────────────────────
        this._createStartOverlay();

        // ── Loop ─────────────────────────────────────────────────────────────
        this.renderer.setAnimationLoop(this.tick.bind(this));
    }

    tick() {
        const dt = this._getDelta();

        // Process audio and trigger behavioural events
        this.audioAnalyser.update(dt);

        // Advance the Behaviour Engine state machines
        this.behaviourEngine.update(dt);

        // Advance the new V2 simulation architecture
        this.magneticWorld.update(dt);

        // Advance event lifecycle — remove dead events
        this.eventQueue.update(dt);

        // Generate the continuous scalar energy field from active events
        this.energyField.update(this.magneticWorld.events);

        // Update analytical ripple waves
        this.rippleEngine.update(dt);

        // Integrate the physics pressure field to generate the final continuous surface
        this.pressureSolver.update(
            dt,
            this.energyField,
            this.rippleEngine,
            this.magneticWorld
        );

        // Break continuous pressure into distinct spike nodes (Rosensweig clusters)
        this.formationSolver.update(dt, this.pressureSolver);

        // ── 6. Render — read spring heights, build instance matrices ──────
        this.spikeRenderer.render(this.surfaceSampler);

        // ── 7. Three.js ───────────────────────────────────────────────────
        this.controls.update();
        this.renderer.render(this.scene, this.camera);
    }

    onResize() {
        this.camera.aspect = window.innerWidth / window.innerHeight;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(window.innerWidth, window.innerHeight);
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    }

    _createStartOverlay() {
        const overlay = document.createElement('div');
        Object.assign(overlay.style, {
            position: 'absolute', top: '0', left: '0', width: '100%', height: '100%',
            backgroundColor: 'rgba(0, 0, 0, 0.8)', color: 'white',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontFamily: 'sans-serif', fontSize: '24px', cursor: 'pointer', zIndex: '9999',
            textTransform: 'uppercase', letterSpacing: '4px'
        });
        overlay.innerText = 'Click to Start Simulation';
        document.body.appendChild(overlay);

        overlay.addEventListener('click', async () => {
            overlay.innerText = 'Loading Audio...';
            try {
                // Ensure AudioContext is resumed (some browsers suspend it until user interaction)
                if (this.audioAnalyser.context && this.audioAnalyser.context.state === 'suspended') {
                    await this.audioAnalyser.context.resume();
                }
                // Try MP3 first, then OGG fallback
                const baseUrl = `${window.location.origin}`;
                const attempts = ['song.mp3', 'song.ogg'];
                let lastError = null;
                for (const file of attempts) {
                    try {
                        await this.audioAnalyser.init(`${baseUrl}/${file}`);
                        overlay.remove();
                        return; // success
                    } catch (e) {
                        console.warn(`[AudioAnalyser] Failed to init with ${file}:`, e);
                        lastError = e;
                    }
                }
                throw lastError || new Error('All audio init attempts failed');
            } catch (err) {
                console.error('Audio initialization error (final):', err);
                overlay.innerText = 'Audio Failed. Check console.';
            }
        });
    }
}

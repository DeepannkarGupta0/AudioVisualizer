import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

import BehaviourEngine from '../simulation/behaviour/BehaviourEngine.js';
import FerrofluidSim from '../simulation/FerrofluidSim.js';
import SmartAudioAnalyser from '../audio/SmartAudioAnalyser.js';
import SpikeRenderer from '../rendering/SpikeRenderer.js';

/**
 * Engine — clean orchestrator for the raymarched dipole-swarm ferrofluid visualizer.
 *
 * Pipeline:
 *   SmartAudioAnalyser (180Hz native coil tap + queued 1024-FFT Meyda; file/drop/mic)
 *     -> BehaviourEngine (coil current envelope, radial waves, mid swirl, treble)
 *     -> FerrofluidSim   (28 dipole peaks, dual-magnet split, droplets, volume conservation)
 *     -> SpikeRenderer   (raymarched SDF obsidian fluid + refracting smoked glass dish)
 */
export default class Engine {
    constructor(container) {
        this.container = container;

        this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
        this.renderer.setSize(window.innerWidth, window.innerHeight);
        // Smart DPR cap prevents 4K/HiDPI raymarch stalls while staying crisp
        this.renderer.setPixelRatio(this._computePixelRatio());
        this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
        container.appendChild(this.renderer.domElement);

        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(0x000000);

        this.camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.1, 100);
        this.camera.position.set(0, 2.35, 4.9);

        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.target.set(0, 0.22, 0);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.06;
        this.controls.enablePan = false;
        this.controls.minDistance = 2.0;
        this.controls.maxDistance = 12.0;
        this.controls.minPolarAngle = 0.12;
        this.controls.maxPolarAngle = Math.PI * 0.475;
        this.controls.update();

        this.behaviourEngine = new BehaviourEngine();
        this.audioAnalyser = new SmartAudioAnalyser(this.behaviourEngine);
        this.ferrofluidSim = new FerrofluidSim();
        this.spikeRenderer = new SpikeRenderer();
        this.scene.add(this.spikeRenderer);

        // ── HUD, Minimal Auto-Hiding Audio Controls & Drag-and-Drop ─────────
        this._hud = this._createSyncHud();
        this._hudVisible = false;
        this._controlsUI = this._createControlsBar();
        this._dropOverlay = this._createDropOverlay();
        this._setupDragDrop();

        this._boundDebugKey = (e) => {
            const k = e.key.toLowerCase();
            if (k === 'd') {
                console.log('[FerrofluidSim]', this.ferrofluidSim.getStats());
            } else if (k === 'a') {
                this._toggleHud();
            } else if (e.code === 'Space' && this.audioAnalyser.isInitialized) {
                e.preventDefault();
                this.audioAnalyser.togglePlayPause();
                this._refreshControls();
            }
        };
        window.addEventListener('keydown', this._boundDebugKey);

        // Read-only telemetry accessor for live sync verification
        window.__ferroTelemetry = () => {
            const sim = this.ferrofluidSim;
            const audio = this.audioAnalyser;
            const st = this.behaviourEngine.getBlobState();
            let maxH = 0;
            for (let i = 0; i < sim.packedSpikes.length; i++) {
                if (sim.packedSpikes[i].height > maxH) maxH = sim.packedSpikes[i].height;
            }
            return {
                audioTime: +audio.lastAudioTime.toFixed(3),
                paused: audio.audioElement ? audio.audioElement.paused : true,
                coilBass: +audio.lastCoilBass.toFixed(3),
                magDrive: +st.magDrive.toFixed(3),
                midDrive: +st.midDrive.toFixed(3),
                trebleDrive: +st.trebleDrive.toFixed(3),
                coilH: +sim.coilH.toFixed(3),
                activeSpikes: sim.activeCount,
                droplets: sim.dropletCount,
                splitAmount: +sim.splitAmount.toFixed(2),
                maxSpikeH: +maxH.toFixed(3),
                bodyR: +sim.bodyR.toFixed(3),
                bodyH: +sim.bodyH.toFixed(3)
            };
        };
        window.__ferroAudio = () => this.audioAnalyser.audioElement;

        this._lastTime = performance.now();
        this._lastHudTime = 0;
        this._lastCtrlTime = 0;
        this._getDelta = () => {
            const now = performance.now();
            const dt = Math.min((now - this._lastTime) / 1000, 0.05);
            this._lastTime = now;
            return dt;
        };

        window.addEventListener('resize', this.onResize.bind(this));
        this._startOverlay = this._createStartOverlay();
        this.renderer.setAnimationLoop(this.tick.bind(this));
    }

    tick() {
        const dt = this._getDelta();

        this.audioAnalyser.update(dt);
        this.behaviourEngine.update(dt);

        const audioState = this.behaviourEngine.getBlobState();
        this.ferrofluidSim.update(dt, audioState);

        this.controls.update();
        this.spikeRenderer.render(this.camera, this.renderer, this.ferrofluidSim, audioState);
        this.renderer.render(this.scene, this.camera);

        const now = performance.now();
        if (this._hudVisible && now - this._lastHudTime >= 66) {
            this._lastHudTime = now;
            this._updateSyncHud(audioState);
        }
        if (this.audioAnalyser.isInitialized && now - this._lastCtrlTime >= 100) {
            this._lastCtrlTime = now;
            this._refreshControls();
        }
    }

    _computePixelRatio() {
        const px = window.innerWidth * window.innerHeight;
        const maxDpr = px > 1.6e6 ? 1.0 : 1.25;
        return Math.min(window.devicePixelRatio || 1, maxDpr);
    }

    onResize() {
        this.camera.aspect = window.innerWidth / window.innerHeight;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(window.innerWidth, window.innerHeight);
        this.renderer.setPixelRatio(this._computePixelRatio());
    }

    _toggleHud() {
        this._hudVisible = !this._hudVisible;
        this._hud.style.display = this._hudVisible ? 'block' : 'none';
    }

    _createSyncHud() {
        const el = document.createElement('div');
        Object.assign(el.style, {
            position: 'fixed', top: '14px', left: '14px', display: 'none',
            padding: '10px 12px', borderRadius: '8px',
            background: 'rgba(6, 8, 12, 0.78)', border: '1px solid rgba(180, 200, 230, 0.16)',
            color: '#d6e2f0', fontFamily: 'monospace', fontSize: '11px', lineHeight: '1.5',
            pointerEvents: 'none', zIndex: '5000', minWidth: '198px',
            backdropFilter: 'blur(8px)'
        });
        document.body.appendChild(el);
        return el;
    }

    _updateSyncHud(st) {
        const sim = this.ferrofluidSim;
        const coil = this.audioAnalyser.lastCoilBass;
        const bar = (v) => {
            const pct = Math.min(100, Math.round(v * 100));
            return `<span style="display:inline-block;width:78px;height:6px;background:#1a2230;border-radius:3px;overflow:hidden;vertical-align:middle;margin-left:6px;"><span style="display:block;width:${pct}%;height:100%;background:#7fb5ff;"></span></span>`;
        };
        this._hud.innerHTML =
            `<div>COIL  ${coil.toFixed(2)}${bar(coil)}</div>` +
            `<div>BASS  ${st.magDrive.toFixed(2)}${bar(Math.min(1, st.magDrive))}</div>` +
            `<div>MID   ${st.midDrive.toFixed(2)}${bar(st.midDrive)}</div>` +
            `<div>TREB  ${st.trebleDrive.toFixed(2)}${bar(st.trebleDrive)}</div>` +
            `<div style="margin-top:4px;color:#8fa6c2;">spk: ${sim.activeCount}  drp: ${sim.dropletCount}  splt: ${sim.splitAmount.toFixed(2)}</div>` +
            `<div style="color:#8fa6c2;">R: ${sim.bodyR.toFixed(2)}  t: ${this.audioAnalyser.lastAudioTime.toFixed(1)}s</div>`;
    }

    _createControlsBar() {
        const bar = document.createElement('div');
        Object.assign(bar.style, {
            position: 'fixed', bottom: '18px', left: '50%', transform: 'translateX(-50%)',
            display: 'flex', alignItems: 'center', gap: '10px',
            padding: '8px 14px', borderRadius: '999px',
            background: 'rgba(8, 11, 16, 0.72)', border: '1px solid rgba(190, 210, 240, 0.16)',
            color: '#d8e3f2', fontFamily: 'system-ui, sans-serif', fontSize: '12px',
            backdropFilter: 'blur(10px)', zIndex: '6000',
            opacity: '0', pointerEvents: 'none', transition: 'opacity 0.28s ease',
            maxWidth: '92vw'
        });

        const btnStyle = {
            background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.12)',
            color: '#e6eef8', borderRadius: '999px', padding: '4px 10px',
            cursor: 'pointer', fontSize: '11px', letterSpacing: '0.4px'
        };

        const playBtn = document.createElement('button');
        playBtn.textContent = 'Pause';
        Object.assign(playBtn.style, btnStyle);
        playBtn.onclick = () => {
            this.audioAnalyser.togglePlayPause();
            this._refreshControls();
        };

        const trackLabel = document.createElement('span');
        Object.assign(trackLabel.style, {
            maxWidth: '140px', overflow: 'hidden', textOverflow: 'ellipsis',
            whiteSpace: 'nowrap', color: '#9fb4cf', fontSize: '11px'
        });

        const scrub = document.createElement('input');
        scrub.type = 'range';
        scrub.min = '0';
        scrub.max = '1000';
        scrub.value = '0';
        Object.assign(scrub.style, { width: '130px', accentColor: '#7fb5ff', cursor: 'pointer' });
        scrub.oninput = () => this.audioAnalyser.seek(Number(scrub.value) / 1000);

        const timeLabel = document.createElement('span');
        Object.assign(timeLabel.style, { fontFamily: 'monospace', fontSize: '11px', color: '#8fa6c2', minWidth: '72px', textAlign: 'center' });

        const vol = document.createElement('input');
        vol.type = 'range';
        vol.min = '0';
        vol.max = '100';
        vol.value = '90';
        vol.title = 'Volume';
        Object.assign(vol.style, { width: '64px', accentColor: '#7fb5ff', cursor: 'pointer' });
        vol.oninput = () => this.audioAnalyser.setVolume(Number(vol.value) / 100);

        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = 'audio/*';
        fileInput.style.display = 'none';
        fileInput.onchange = async () => {
            const file = fileInput.files?.[0];
            if (!file) return;
            await this._loadDroppedFile(file);
            fileInput.value = '';
        };

        const fileBtn = document.createElement('button');
        fileBtn.textContent = 'File';
        Object.assign(fileBtn.style, btnStyle);
        fileBtn.onclick = () => fileInput.click();

        const micBtn = document.createElement('button');
        micBtn.textContent = 'Mic';
        Object.assign(micBtn.style, btnStyle);
        micBtn.onclick = async () => {
            try {
                await this.audioAnalyser.useMic();
                this._dismissStartOverlay();
                this._showBar();
                this._refreshControls();
            } catch (err) {
                console.warn('[SmartAudio] Mic failed:', err);
                micBtn.textContent = 'No Mic';
                setTimeout(() => { micBtn.textContent = 'Mic'; }, 1800);
            }
        };

        const hudBtn = document.createElement('button');
        hudBtn.textContent = 'HUD';
        Object.assign(hudBtn.style, btnStyle);
        hudBtn.onclick = () => this._toggleHud();

        bar.append(playBtn, trackLabel, scrub, timeLabel, vol, fileBtn, micBtn, hudBtn, fileInput);
        document.body.appendChild(bar);

        // Fade controls in on pointer activity, auto-hide after 2.6s
        this._barHideTimer = null;
        this._showBar = () => {
            if (!this.audioAnalyser.isInitialized) return;
            bar.style.opacity = '1';
            bar.style.pointerEvents = 'auto';
            clearTimeout(this._barHideTimer);
            this._barHideTimer = setTimeout(() => {
                if (!bar.matches(':hover')) {
                    bar.style.opacity = '0';
                    bar.style.pointerEvents = 'none';
                }
            }, 2600);
        };
        window.addEventListener('pointermove', this._showBar);

        return { bar, playBtn, trackLabel, scrub, timeLabel, micBtn };
    }

    _refreshControls() {
        const st = this.audioAnalyser.getPlaybackState();
        const ui = this._controlsUI;
        ui.trackLabel.textContent = st.trackName;
        ui.playBtn.textContent = st.playing ? 'Pause' : 'Play';
        ui.playBtn.style.display = st.mode === 'mic' ? 'none' : 'inline-block';
        ui.scrub.style.display = st.mode === 'mic' ? 'none' : 'inline-block';
        ui.timeLabel.style.display = st.mode === 'mic' ? 'none' : 'inline-block';
        ui.micBtn.style.borderColor = st.mode === 'mic' ? 'rgba(127,181,255,0.8)' : 'rgba(255,255,255,0.12)';

        if (st.mode === 'file' && st.duration > 0) {
            if (document.activeElement !== ui.scrub) {
                ui.scrub.value = String(Math.round((st.currentTime / st.duration) * 1000));
            }
            const fmt = (sec) => {
                const m = Math.floor(sec / 60);
                const s = Math.floor(sec % 60).toString().padStart(2, '0');
                return `${m}:${s}`;
            };
            ui.timeLabel.textContent = `${fmt(st.currentTime)}/${fmt(st.duration)}`;
        }
    }

    _createDropOverlay() {
        const el = document.createElement('div');
        Object.assign(el.style, {
            position: 'fixed', inset: '0', display: 'none',
            alignItems: 'center', justifyContent: 'center',
            background: 'rgba(8, 14, 24, 0.72)', border: '2px dashed rgba(127,181,255,0.55)',
            color: '#d8e8ff', fontFamily: 'system-ui, sans-serif', fontSize: '20px',
            letterSpacing: '2px', zIndex: '9998', pointerEvents: 'none', backdropFilter: 'blur(6px)'
        });
        el.textContent = 'Drop Audio File (.mp3 / .wav / .ogg / .flac)';
        document.body.appendChild(el);
        return el;
    }

    _setupDragDrop() {
        let depth = 0;
        window.addEventListener('dragenter', (e) => {
            e.preventDefault();
            depth++;
            this._dropOverlay.style.display = 'flex';
        });
        window.addEventListener('dragover', (e) => e.preventDefault());
        window.addEventListener('dragleave', (e) => {
            e.preventDefault();
            depth = Math.max(0, depth - 1);
            if (depth === 0) this._dropOverlay.style.display = 'none';
        });
        window.addEventListener('drop', async (e) => {
            e.preventDefault();
            depth = 0;
            this._dropOverlay.style.display = 'none';
            const file = e.dataTransfer?.files?.[0];
            if (file && (file.type.startsWith('audio/') || /\.(mp3|wav|ogg|flac|m4a)$/i.test(file.name))) {
                await this._loadDroppedFile(file);
            }
        });
    }

    async _loadDroppedFile(file) {
        try {
            await this.audioAnalyser.loadFile(file);
            this._dismissStartOverlay();
            this._showBar();
            this._refreshControls();
        } catch (err) {
            console.error('[SmartAudio] Failed to load dropped file:', err);
        }
    }

    _dismissStartOverlay() {
        if (this._startOverlay) {
            this._startOverlay.remove();
            this._startOverlay = null;
        }
    }

    _createStartOverlay() {
        const overlay = document.createElement('div');
        Object.assign(overlay.style, {
            position: 'absolute', top: '0', left: '0', width: '100%', height: '100%',
            backgroundColor: 'rgba(0, 0, 0, 0.36)', color: 'white',
            display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
            gap: '12px', fontFamily: 'sans-serif', cursor: 'pointer', zIndex: '9999',
            textTransform: 'uppercase', letterSpacing: '4px', fontSize: '18px'
        });
        const title = document.createElement('div');
        title.textContent = 'Click to Start Simulation';
        const hint = document.createElement('div');
        hint.textContent = 'or drop any audio file  •  press A for live meter';
        Object.assign(hint.style, { fontSize: '11px', letterSpacing: '2px', opacity: '0.68' });
        overlay.append(title, hint);
        document.body.appendChild(overlay);

        overlay.addEventListener('click', async () => {
            title.textContent = 'Loading Audio...';
            try {
                const baseUrl = `${window.location.origin}`;
                const attempts = ['song.mp3', 'song.ogg'];
                let lastError = null;
                for (const file of attempts) {
                    try {
                        await this.audioAnalyser.init(`${baseUrl}/${file}`, file);
                        this._dismissStartOverlay();
                        this._showBar();
                        return;
                    } catch (e) {
                        console.warn(`[AudioAnalyser] Failed to init with ${file}:`, e);
                        lastError = e;
                    }
                }
                throw lastError || new Error('All audio init attempts failed');
            } catch (err) {
                console.error('Audio initialization error (final):', err);
                title.textContent = 'Audio Failed. Check console.';
            }
        });
        return overlay;
    }
}

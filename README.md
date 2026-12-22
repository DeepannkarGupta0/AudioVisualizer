# ChaosByDesign — Raymarched Ferrofluid Audio Visualizer

Real-time WebGL ferrofluid visualizer driven by a dual-path audio pipeline and a raymarched signed-distance-field (SDF) renderer in a dark studio smoked-glass chamber.

<p align="center">
  <a href="https://chaos-by-design-two.vercel.app"><strong>Live Demo: chaos-by-design-two.vercel.app</strong></a>
  &nbsp;&middot;&nbsp;
  <a href="docs/media/demo.mp4">Watch MP4 clip (142 KB)</a>
</p>

<p align="center">
  <img src="docs/media/demo.gif" alt="ChaosByDesign live ferrofluid demo" width="720" />
</p>

## Gallery

| Peak Crown & Pinching Droplets | Macro Close-Up (Zero Polygons) |
| :---: | :---: |
| ![Peak ferrofluid crown](docs/media/hero.png) | ![Macro close-up](docs/media/closeup.png) |
| **Live Telemetry HUD (`A`) & Mid-Air Splash** | **Resting Drop & Auto-Hiding Controls** |
| ![Live telemetry HUD](docs/media/hud.png) | ![Resting obsidian drop](docs/media/rest.png) |

## Architecture

- **[src/audio/SmartAudioAnalyser.js](src/audio/SmartAudioAnalyser.js)** — Dual-path low-latency audio analyzer:
  - Native Web Audio low-pass `BiquadFilterNode` (`180 Hz`) → `AnalyserNode` (`fftSize = 1024`) read every render frame for direct electromagnet coil current (`<180 Hz`).
  - Queued `1024`-FFT **Meyda** frames feeding [src/audio/OnsetDetector.js](src/audio/OnsetDetector.js) (spectral-flux onsets + mid/treble envelopes) with no dropped frames at 60 Hz or duplicate-frame median bias at 120 Hz+.
  - Supports bundled audio (`song.mp3` / `song.ogg`), drag-and-drop / file picker (`.mp3`, `.wav`, `.ogg`, `.flac`, `.m4a`), and live microphone input (routed without speaker feedback).
- **[src/simulation/behaviour/BehaviourEngine.js](src/simulation/behaviour/BehaviourEngine.js)** — Fast attack/release coil envelopes, overlapping radial bass shockwaves, mid swirl, and treble shimmer.
- **[src/simulation/FerrofluidSim.js](src/simulation/FerrofluidSim.js)** — Free-roaming dipole swarm (`MAX_SPIKES = 28`, 4 physics substeps/frame, frame-rate-independent exponential tracking + substepped vertical spring stable even at 20 fps):
  - Pairwise dipole-dipole repulsion ($F \propto e_i e_j / (r^2 + \epsilon^2)^2$) + pole attraction + incompressible swirl + viscous tip lag.
  - Valley nucleation (Poisson-gap spawning), coalescence/merging, true dipole field-line flare angles, and spike-frustum volume conservation.
  - Dual-magnet pole splitting on strong mid + bass energy and up to `6` ballistic satellite droplets on heavy bass surges.
- **[src/rendering/SpikeRenderer.js](src/rendering/SpikeRenderer.js)** — Pure raymarched SDF shader:
  - Concave curved `sdFerroSpike` profiles blended via cubic smooth-min (`smin`) for continuous surface-tension bridges with zero polygons or faceting.
  - Analytic ray-sphere bounding culls for fluid and glass wall, secondary mirror reflections on the smoked glass floor, `ior 1.48` glass wall refraction with grazing dispersion, procedural dark softbox reflections, and ACES filmic tonemapping.
- **[src/core/Engine.js](src/core/Engine.js)** — Three.js WebGL host, clamped `OrbitControls`, adaptive DPR cap, throttled auto-hiding audio control bar, drag-and-drop overlay, and toggleable sync HUD.

## Controls

| Input | Action |
|---|---|
| `Click` / drop file | Start default track or load any local audio file |
| Mouse move | Reveal bottom controls (`Play/Pause`, scrub, volume, `File`, `Mic`, `HUD`) |
| `Space` | Play / Pause |
| `A` | Toggle live `COIL / BASS / MID / TREB / spk / drp / splt / R` HUD |
| `B` / `M` / `T` / `S` | Manual bass pulse / mid swell / treble shimmer / silence |
| `D` | Log `FerrofluidSim` state to console |

## Run

```bash
npm install
npm run dev
npm run build
```

## Measured Sync (60 s of `public/song.mp3` @ 60 fps)

- `r(subBass, coilH) = +0.849` (`0 ms` lag)
- `r(subBass, bodyR) = -0.656` (base contracts as spikes erupt)
- `activeSpikes`: `0 → 28` (`0` spikes / `bodyR = 0.98` when paused)

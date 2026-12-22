/**
 * FerrofluidSim — Real-time free-roaming magnetic dipole particle swarm.
 *
 * Replaces hardcoded concentric ring puppets with N = 28 independent Rosensweig
 * instability peaks driven by:
 *   1. Real dipole magnetic field of a submerged coil/magnet (depth z_m).
 *   2. Radial pole attraction proportional to live audio coil current H(t).
 *   3. Pairwise dipole-dipole repulsion (F ~ 1/r^4) — spikes self-organize
 *      organically into shifting imperfect clusters with NO fixed grid!
 *   4. Dynamic nucleation & coalescence:
 *        - Silence (H ≈ 0): 0 spikes -> melts into a single smooth black drop.
 *        - Low bass: 2–5 fat lobes drifting apart.
 *        - Peak drop: 20–28 dense sharp peaks shoving each other aside.
 *        - Squeezing two peaks together merges the weaker into the stronger;
 *          new peaks nucleate in the lowest-density magnetic valley (Poisson gap).
 *   5. Incompressible mid-frequency swirl + real viscous tip lag behind velocity.
 *   6. True volume conservation: total spike volume is subtracted from the
 *      base puddle volume so the pool visibly drains/shrinks as spikes erupt.
 */

export const MAX_SPIKES = 28;
export const MAX_DROPLETS = 6;

export default class FerrofluidSim {
    constructor() {
        // Constant total ferrofluid volume (world units^3, tuned for a lush resting drop)
        this.totalVolume = 0.78;
        this.minBodyVolume = 0.24;

        // Magnetic pole depth below the glass floor (y = 0) for true dipole field lines
        this.magnetDepth = 0.92;
        this.maxDishRadius = 1.62;

        // Derived body dimensions read by the raymarch shader
        this.bodyR = 0.94;
        this.bodyH = 0.24;
        this.poolR = 1.02;
        this.smoothK = 0.145;
        this.boundCenterY = 0.35;
        this.boundRadius = 1.45;

        // Dynamic coil pole bias (gentle low-freq drift driven by mids, never spinning robotically)
        this.poleX = 0;
        this.poleZ = 0;
        this.poleVelX = 0;
        this.poleVelZ = 0;

        // Effective coil current (0 = off/silence, 1+ = strong bass drop)
        this.coilH = 0;
        this.coilVel = 0;

        // Sloshing body wobble offset (reacts to net swarm momentum)
        this.bodyShiftX = 0;
        this.bodyShiftZ = 0;

        // Pool of MAX_SPIKES free-roaming peak slots
        this.spikes = [];
        for (let i = 0; i < MAX_SPIKES; i++) {
            this.spikes.push({
                active: false,
                x: 0,
                z: 0,
                vx: 0,
                vz: 0,
                energy: 0,       // 0 = dissolved, 1 = fully formed peak
                height: 0,
                vh: 0,
                tipLagX: 0,
                tipLagZ: 0,
                tipLagVx: 0,
                tipLagVz: 0,
                rBase: 0.08,
                rTip: 0.0,
                bx: 0, by: 0, bz: 0,
                tx: 0, ty: 0, tz: 0,
                age: 0,
                seed: (i * 1.61803398875) % 1.0,
                threshold: 0.06 + (i / MAX_SPIKES) * 0.72
            });
        }

        // Dual-magnet secondary coil (splits the ferrofluid into two bridged lobes on strong mids)
        this.splitAmount = 0;
        this.splitAngle = 0.6;
        this.pole1X = 0;
        this.pole1Z = 0;
        this.pole2X = 0;
        this.pole2Z = 0;
        this.lobe2Scale = 0;
        this.body1R = 0.94;
        this.body2R = 0;

        // Ballistic satellite droplets pinched off from tall spike tips on heavy bass slams
        this.droplets = [];
        for (let i = 0; i < MAX_DROPLETS; i++) {
            this.droplets.push({
                active: false,
                x: 0, y: 0, z: 0,
                vx: 0, vy: 0, vz: 0,
                r: 0
            });
        }
        this.packedDroplets = [];
        this.dropletCount = 0;
        this._prevCoilH = 0;
        this._dropletCooldown = 0;

        // Packed output list (active spikes sorted to front for fast GPU early-break)
        this.activeCount = 0;
        this.packedSpikes = [];

        this._time = 0;
        this._spawnCooldown = 0;
        this._lastLog = 0;
    }

    /**
     * Advance the dipole particle swarm and conserve total fluid volume.
     *
     * @param {number} dt          Delta time in seconds
     * @param {object} audioState  From BehaviourEngine.getBlobState()
     */
    update(dt, audioState) {
        const safeDt = Math.min(dt, 0.05);
        this._time += safeDt;

        const targetH = audioState ? audioState.magDrive : 0;
        const mid = audioState ? audioState.midDrive : 0;
        const treble = audioState ? audioState.trebleDrive : 0;
        const sampleWaves = audioState && audioState.sampleWaves ? audioState.sampleWaves : () => 0;

        // 1. Frame-rate-independent coil current tracking (exact exponential, never overshoots)
        this._prevCoilH = this.coilH;
        const coilRate = targetH > this.coilH ? 60.0 : 32.0;
        const coilAlpha = 1.0 - Math.exp(-coilRate * safeDt);
        this.coilH += (targetH - this.coilH) * coilAlpha;
        this.coilH = Math.max(0.0, Math.min(1.35, this.coilH));

        const H = this.coilH;
        const Hnorm = Math.min(1.0, H / (1.0 + H * 0.16));
        const coilSurge = (H - this._prevCoilH) / Math.max(safeDt, 1e-4);

        // 2. Dual-magnet pole splitting on strong mids + gentle organic drift (substepped for stability)
        const goalPoleX = (Math.sin(this._time * 0.73) * 0.6 + Math.sin(this._time * 1.91) * 0.4) * 0.12 * mid;
        const goalPoleZ = (Math.cos(this._time * 0.61) * 0.6 + Math.cos(this._time * 1.57) * 0.4) * 0.12 * mid;
        const poleAlpha = 1.0 - Math.exp(-10.0 * safeDt);
        this.poleX += (goalPoleX - this.poleX) * poleAlpha;
        this.poleZ += (goalPoleZ - this.poleZ) * poleAlpha;

        // Secondary magnet separates smoothly during strong mid+bass energy (or [M] bursts)
        this.splitAngle += safeDt * (0.28 + mid * 0.42);
        const splitTarget = Math.min(1.0, Math.max(0.0, (mid - 0.34) * 1.85) * Math.min(1.0, Hnorm * 1.8));
        const splitRate = splitTarget > this.splitAmount ? 4.5 : 3.2;
        this.splitAmount += (splitTarget - this.splitAmount) * (1.0 - Math.exp(-splitRate * safeDt));

        const sep = this.splitAmount * 0.92;
        const sCos = Math.cos(this.splitAngle);
        const sSin = Math.sin(this.splitAngle);
        this.pole1X = this.poleX - sCos * sep * 0.46;
        this.pole1Z = this.poleZ - sSin * sep * 0.46;
        this.pole2X = this.poleX + sCos * sep * 0.54;
        this.pole2Z = this.poleZ + sSin * sep * 0.54;
        this.lobe2Scale = this.splitAmount;

        // 3. Target spike count scales nonlinearly with field strength H (real Rosensweig behavior!)
        //    Silence (H < 0.08): 0 spikes -> completely flat glossy black drop
        //    Low bass (0.25): 3–6 wide organic lobes
        //    Mid bass (0.55): 12–16 spikes
        //    Full drop (0.9+): 24–28 tightly packed sharp spikes
        const hAct = Math.max(0, (Hnorm - 0.10) / 0.86);
        const targetCount = Hnorm < 0.11 ? 0 : Math.min(MAX_SPIKES, Math.max(1, Math.round(Math.pow(hAct, 1.15) * MAX_SPIKES)));

        // Count active spikes
        let currentActive = 0;
        for (let i = 0; i < MAX_SPIKES; i++) {
            if (this.spikes[i].active) currentActive++;
        }

        // 4. Dynamic Valley Nucleation: spawn rapidly enough to hit kicks in ~1 frame!
        this._spawnCooldown -= safeDt;
        if (currentActive < targetCount && this._spawnCooldown <= 0) {
            const toSpawn = Math.min(targetCount - currentActive, Hnorm > 0.45 ? 8 : 3);
            for (let n = 0; n < toSpawn; n++) {
                const slot = this.spikes.find((s) => !s.active);
                if (!slot) break;
                const pos = this._findLowestDensitySpot(Hnorm);
                slot.active = true;
                slot._retiring = false;
                slot.x = pos.x;
                slot.z = pos.z;
                const d = Math.hypot(pos.x - this.poleX, pos.z - this.poleZ) + 1e-4;
                slot.vx = ((pos.x - this.poleX) / d) * 0.35 * Hnorm;
                slot.vz = ((pos.z - this.poleZ) / d) * 0.35 * Hnorm;
                slot.energy = Math.min(0.45, 0.2 + Hnorm * 0.3);
                slot.height = 0.04;
                slot.vh = 1.4 * Hnorm;
                slot.tipLagX = 0;
                slot.tipLagZ = 0;
                slot.tipLagVx = 0;
                slot.tipLagVz = 0;
                slot.age = 0;
                currentActive++;
            }
            this._spawnCooldown = 0.016;
        }

        // 5. Excess spike retirement: retire lowest-energy peripheral spikes when field drops
        if (currentActive > targetCount) {
            const activeList = this.spikes.filter((s) => s.active);
            // Peripheral + youngest/weakest spikes melt back into the pool first
            activeList.sort((a, b) => {
                const da = Math.hypot(a.x - this.poleX, a.z - this.poleZ);
                const db = Math.hypot(b.x - this.poleX, b.z - this.poleZ);
                return (b.energy * 0.6 - db * 0.4) - (a.energy * 0.6 - da * 0.4);
            });
            for (let k = activeList.length - 1; k >= targetCount; k--) {
                activeList[k].energy = Math.min(activeList[k].energy, 0.35);
                activeList[k]._retiring = true;
            }
        }
        // Un-retire if field jumped back up
        for (let i = 0; i < MAX_SPIKES; i++) {
            const s = this.spikes[i];
            if (s.active && s._retiring && currentActive <= targetCount) {
                s._retiring = false;
            }
        }

        // 6. Multi-substep Dipole N-Body Physics (4 substeps = rock-solid 1/r^4 repulsion!)
        const substeps = 4;
        const subDt = safeDt / substeps;
        const kPole = 3.2 + Hnorm * 5.8;       // Tighter magnetic pull at higher current
        const kRepulse = 0.011 + Hnorm * 0.022; // Stronger dipole repulsion between tall spikes
        const viscousDrag = 6.2;                // Thick ferrofluid carrier oil damping
        const swirlStrength = 0.55 * mid + 0.14 * Hnorm;

        for (let step = 0; step < substeps; step++) {
            for (let i = 0; i < MAX_SPIKES; i++) {
                const a = this.spikes[i];
                if (!a.active) continue;

                // Dual-magnet pole attraction (pulls toward nearest active magnet pole when splitting!)
                const d1x = a.x - this.pole1X;
                const d1z = a.z - this.pole1Z;
                const d2x = a.x - this.pole2X;
                const d2z = a.z - this.pole2Z;
                const dist1Sq = d1x * d1x + d1z * d1z;
                const dist2Sq = d2x * d2x + d2z * d2z;
                const usePole2 = this.splitAmount > 0.18 && dist2Sq < dist1Sq;
                const dxp = usePole2 ? d2x : d1x;
                const dzp = usePole2 ? d2z : d1z;
                const distP = Math.hypot(dxp, dzp);
                let fx = -kPole * dxp;
                let fz = -kPole * dzp;

                // Subtle radial shockwave push when bass kicks pass through this radius
                const wavePush = sampleWaves(distP);
                if (wavePush > 0.01 && distP > 0.02) {
                    fx += (dxp / distP) * wavePush * 3.8;
                    fz += (dzp / distP) * wavePush * 3.8;
                }

                // Divergence-free incompressible swirl (mid-driven liquid agitation)
                if (swirlStrength > 0.01) {
                    const rSwirl = Math.hypot(dxp, dzp);
                    const sAngle = Math.sin(this._time * 0.9 + a.seed * 6.28318);
                    const sMag = swirlStrength * Math.min(1.0, rSwirl * 1.4) * (0.45 + 0.55 * sAngle);
                    fx += -dzp * sMag * 2.1;
                    fz += dxp * sMag * 2.1;
                }

                // Pairwise dipole-dipole repulsion: F ~ e_i * e_j / (r^2 + eps^2)^2
                for (let j = i + 1; j < MAX_SPIKES; j++) {
                    const b = this.spikes[j];
                    if (!b.active) continue;

                    let dx = a.x - b.x;
                    let dz = a.z - b.z;
                    const d2 = dx * dx + dz * dz;
                    const eps2 = 0.048; // Softening radius prevents numerical explosions

                    if (d2 < 1e-6) {
                        dx = Math.cos(a.seed * 6.28318 + j) * 0.01;
                        dz = Math.sin(a.seed * 6.28318 + j) * 0.01;
                    }
                    const invDenom = 1.0 / Math.pow(d2 + eps2, 2.0);
                    const rep = kRepulse * (0.35 + a.energy * 0.65) * (0.35 + b.energy * 0.65) * invDenom;
                    const dLen = Math.sqrt(d2 + 1e-6);
                    const rx = (dx / dLen) * rep;
                    const rz = (dz / dLen) * rep;

                    fx += rx;
                    fz += rz;
                    b._fx = (b._fx || 0) - rx;
                    b._fz = (b._fz || 0) - rz;
                }

                fx += a._fx || 0;
                fz += a._fz || 0;
                a._fx = 0;
                a._fz = 0;

                // Semi-implicit Euler integration with oil viscosity
                a.vx += (fx - a.vx * viscousDrag) * subDt;
                a.vz += (fz - a.vz * viscousDrag) * subDt;
                a.x += a.vx * subDt;
                a.z += a.vz * subDt;

                // Soft magnetic containment inside the fluid dish footprint
                const maxR = Math.min(this.maxDishRadius, 0.72 + Hnorm * 0.42);
                const rNow = Math.hypot(a.x, a.z);
                if (rNow > maxR) {
                    const inv = maxR / rNow;
                    a.x *= inv;
                    a.z *= inv;
                    const dot = (a.vx * a.x + a.vz * a.z) / maxR;
                    if (dot > 0) {
                        a.vx -= (a.x / maxR) * dot * 1.4;
                        a.vz -= (a.z / maxR) * dot * 1.4;
                    }
                }
            }
        }

        // 7. Coalescence / Merging check: if two active peaks crush too close, weaker merges into stronger
        for (let i = 0; i < MAX_SPIKES; i++) {
            const a = this.spikes[i];
            if (!a.active || a.age < 0.14) continue;
            for (let j = i + 1; j < MAX_SPIKES; j++) {
                const b = this.spikes[j];
                if (!b.active || b.age < 0.14) continue;
                const d = Math.hypot(a.x - b.x, a.z - b.z);
                if (d < 0.145) {
                    const winner = a.height >= b.height ? a : b;
                    const loser = winner === a ? b : a;
                    // Conserve momentum & absorb spike mass smoothly
                    winner.vx = (winner.vx * 0.65 + loser.vx * 0.35);
                    winner.vz = (winner.vz * 0.65 + loser.vz * 0.35);
                    winner.vh += loser.height * 3.0;
                    winner.energy = Math.min(1.15, winner.energy + loser.energy * 0.35);
                    loser.active = false;
                    loser._retiring = false;
                    loser.energy = 0;
                    loser.height = 0;
                    loser.rTip = 0;
                }
            }
        }

        // 8. Update energies, heights, crowding suppression, and viscous tip lag
        let totalSpikeVol = 0;
        let comX = 0;
        let comZ = 0;
        let weightSum = 0;

        for (let i = 0; i < MAX_SPIKES; i++) {
            const s = this.spikes[i];
            if (!s.active) continue;

            s.age += safeDt;

            // Smooth energy growth / collapse
            const distP = Math.hypot(s.x - this.poleX, s.z - this.poleZ);
            const fieldFalloff = 1.0 / (1.0 + distP * distP * 1.45);
            const targetE = s._retiring
                ? 0.0
                : Math.min(1.15, Math.max(0.0, (0.38 + 0.72 * Hnorm) * (0.62 + 0.52 * fieldFalloff)));

            const eRate = targetE > s.energy ? 65.0 : 42.0;
            s.energy += (targetE - s.energy) * (1.0 - Math.exp(-eRate * safeDt));

            if ((s._retiring && s.energy < 0.08 && s.height < 0.065) || (Hnorm < 0.10 && s.height < 0.04)) {
                s.active = false;
                s._retiring = false;
                s.energy = 0;
                s.height = 0;
                s.vh = 0;
                s.rTip = 0;
                continue;
            }

            // Local crowding reduces height slightly while wave bursts boost it sharply!
            const waveBoost = sampleWaves(distP);
            const trebJitter = Math.sin(this._time * 18.0 + s.seed * 31.4) * 0.045 * treble;
            const organicScale = 0.86 + 0.28 * s.seed;
            const maxH = (0.36 + 0.50 * fieldFalloff) * organicScale;
            const targetHSpike = s._retiring
                ? 0.0
                : Math.max(0.0, maxH * Math.min(1.22, s.energy * 0.96 + waveBoost * 0.20 + Math.max(0, trebJitter)));

            // Substepped critically damped spring (STABLE at ANY frame rate, even 10–20 fps!)
            const hStiff = 900.0;
            const hDamp = 58.0;
            const hSub = 4;
            const hDt = safeDt / hSub;
            for (let hs = 0; hs < hSub; hs++) {
                s.vh += ((targetHSpike - s.height) * hStiff - s.vh * hDamp) * hDt;
                s.vh = Math.max(-12.0, Math.min(12.0, s.vh));
                s.height = Math.max(0.0, Math.min(1.28, s.height + s.vh * hDt));
            }

            // Viscous tip inertia (exponentially stable at low FPS!)
            const lagGoalX = -s.vx * (0.14 + s.height * 0.24);
            const lagGoalZ = -s.vz * (0.14 + s.height * 0.24);
            const lagAlpha = 1.0 - Math.exp(-14.0 * safeDt);
            s.tipLagX += (lagGoalX - s.tipLagX) * lagAlpha;
            s.tipLagZ += (lagGoalZ - s.tipLagZ) * lagAlpha;

            // Clamp lag so thin tips never kink
            const lagMag = Math.hypot(s.tipLagX, s.tipLagZ);
            if (lagMag > 0.16) {
                const k = 0.16 / lagMag;
                s.tipLagX *= k;
                s.tipLagZ *= k;
            }

            // Thick glossy conical base tapering smoothly to a sleek liquid apex
            const actFrac = Math.min(1.0, s.height / 0.16);
            s.rBase = 0.062 + actFrac * (0.088 + 0.044 * fieldFalloff);
            s.rTip = actFrac < 0.04 ? 0.0 : (0.008 + actFrac * (0.008 + 0.004 * fieldFalloff));

            // Frustum volume of this rounded-cone spike (real volume conservation!)
            const rb = s.rBase;
            const rt = s.rTip;
            totalSpikeVol += (Math.PI / 3.0) * s.height * (rb * rb + rb * rt + rt * rt);

            comX += s.x * s.energy;
            comZ += s.z * s.energy;
            weightSum += s.energy;
        }

        // 9. Solve true volume-conserving body dimensions: V_body = V_total - V_spikes
        const bodyVol = Math.max(this.minBodyVolume, this.totalVolume - totalSpikeVol * 0.85);
        // Taller aspect ratio as coil current pulls fluid vertically toward the pole
        const aspectH = 0.26 + Hnorm * 0.30; // H / R ratio
        // Ellipsoid upper-cap approximation: V ≈ 0.55 * (4/3 * pi * R^2 * H) = 2.3 * aspectH * R^3
        const rawR = Math.cbrt(bodyVol / (2.25 * aspectH));
        const targetBodyR = Math.max(0.56, Math.min(0.98, rawR));
        const targetBodyH = Math.max(0.20, Math.min(0.46, targetBodyR * aspectH));

        this.bodyR += (targetBodyR - this.bodyR) * (1.0 - Math.exp(-34.0 * safeDt));
        this.bodyH += (targetBodyH - this.bodyH) * (1.0 - Math.exp(-34.0 * safeDt));
        this.poolR = this.bodyR + Math.max(0.05, 0.10 - Hnorm * 0.035);
        this.smoothK = 0.175 - Hnorm * 0.032;

        // Dual-lobe body radii (smoothly splits volume into two bridged blobs)
        this.body1R = this.bodyR * (1.0 - this.splitAmount * 0.22);
        this.body2R = this.bodyR * Math.min(0.68, this.splitAmount * 0.72);

        // Subtle base center-of-mass follow
        const goalShiftX = weightSum > 0.01 ? (comX / weightSum) * 0.22 : 0;
        const goalShiftZ = weightSum > 0.01 ? (comZ / weightSum) * 0.22 : 0;
        const shiftAlpha = 1.0 - Math.exp(-6.0 * safeDt);
        this.bodyShiftX += (goalShiftX - this.bodyShiftX) * shiftAlpha;
        this.bodyShiftZ += (goalShiftZ - this.bodyShiftZ) * shiftAlpha;

        // 10. Compute final 3D base/tip geometry using TRUE magnetic dipole field lines!
        //     Dipole field vector for magnet at (poleX, -magnetDepth, poleZ):
        //     B = (3(m·r)r - m r^2) / r^5  with vertical moment m = (0, 1, 0)
        //     => B_r = 3 * r_horiz * z_m,  B_y = 2 * z_m^2 - r_horiz^2
        const packed = [];
        let maxExtent = Math.max(this.poolR, this.bodyH) + 0.12;

        for (let i = 0; i < MAX_SPIKES; i++) {
            const s = this.spikes[i];
            if (!s.active || s.rTip < 0.002) continue;

            // Compute flare relative to whichever magnet pole owns this spike!
            const d1x = s.x - this.pole1X;
            const d1z = s.z - this.pole1Z;
            const d2x = s.x - this.pole2X;
            const d2z = s.z - this.pole2Z;
            const usePole2 = this.splitAmount > 0.18 && (d2x * d2x + d2z * d2z) < (d1x * d1x + d1z * d1z);
            const dx = usePole2 ? d2x : d1x;
            const dz = usePole2 ? d2z : d1z;
            const distP = Math.hypot(dx, dz);
            const ownerR = usePole2 ? Math.max(0.28, this.body2R) : Math.max(0.28, this.body1R);

            // Anchor base smoothly into the curved sessile lobe
            const normR = Math.min(0.96, distP / ownerR);
            const by = Math.max(0.025, this.bodyH * 0.62 * Math.sqrt(Math.max(0.0, 1.0 - normR * normR * 0.72)));

            // Real magnetic dipole field direction at (dx, by + magnetDepth, dz)
            const zm = by + this.magnetDepth;
            const r2 = distP * distP;
            const br = 3.0 * distP * zm;
            const byField = Math.max(0.25, 2.0 * zm * zm - r2);
            const bLen = Math.hypot(br, byField) + 1e-6;
            // Slightly moderate the flare so outer spikes stay gorgeous & cohesive inside the dish
            const sinFlare = Math.min(0.76, (br / bLen) * 0.78);
            const cosFlare = Math.sqrt(Math.max(0.0, 1.0 - sinFlare * sinFlare));
            const ux = distP > 1e-4 ? dx / distP : 0;
            const uz = distP > 1e-4 ? dz / distP : 0;

            s.bx = s.x;
            s.by = by;
            s.bz = s.z;
            s.tx = s.x + ux * sinFlare * s.height + s.tipLagX;
            s.ty = Math.max(0.025, by + cosFlare * s.height);
            s.tz = s.z + uz * sinFlare * s.height + s.tipLagZ;

            const tipDist = Math.hypot(s.tx, s.ty - 0.35, s.tz) + s.rTip;
            if (tipDist > maxExtent) maxExtent = tipDist;

            packed.push(s);
        }

        // Pack active spikes strictly at front so GPU loop breaks immediately at uActiveCount
        this.packedSpikes = packed;
        this.activeCount = packed.length;

        // 11. Ballistic satellite droplets pinched off from tall spikes on strong bass slams
        this._dropletCooldown -= safeDt;
        if (coilSurge > 2.4 && Hnorm > 0.58 && packed.length >= 6 && this._dropletCooldown <= 0) {
            // Spawn 1–2 droplets from the tallest spikes
            const sorted = packed.slice().sort((a, b) => b.height - a.height);
            const countToSpawn = coilSurge > 5.0 ? 2 : 1;
            let spawned = 0;
            for (let n = 0; n < countToSpawn && n < sorted.length; n++) {
                const slot = this.droplets.find((d) => !d.active);
                if (!slot) break;
                const src = sorted[n];
                const dLen = Math.hypot(src.tx, src.tz) + 1e-4;
                slot.active = true;
                slot.x = src.tx;
                slot.y = src.ty + 0.02;
                slot.z = src.tz;
                slot.vx = (src.tx / dLen) * (0.45 + Math.random() * 0.35) + src.vx * 0.3;
                slot.vy = 1.65 + Math.random() * 0.75;
                slot.vz = (src.tz / dLen) * (0.45 + Math.random() * 0.35) + src.vz * 0.3;
                slot.r = 0.042 + Math.random() * 0.022;
                spawned++;
            }
            if (spawned > 0) this._dropletCooldown = 0.28;
        }

        const packedDrop = [];
        for (let i = 0; i < MAX_DROPLETS; i++) {
            const dr = this.droplets[i];
            if (!dr.active) continue;
            // Gravity + gentle magnetic pullback toward center pole
            dr.vy -= 5.8 * safeDt;
            dr.vx -= dr.x * 1.4 * safeDt;
            dr.vz -= dr.z * 1.4 * safeDt;
            dr.x += dr.vx * safeDt;
            dr.y += dr.vy * safeDt;
            dr.z += dr.vz * safeDt;

            // Clamp inside glass wall
            const drR = Math.hypot(dr.x, dr.z);
            if (drR > 1.72) {
                dr.x *= 1.72 / drR;
                dr.z *= 1.72 / drR;
                dr.vx *= -0.25;
                dr.vz *= -0.25;
            }
            // Re-absorb cleanly once droplet drops back into the liquid pool
            if (dr.y <= 0.04 && dr.vy < 0) {
                dr.active = false;
                dr.r = 0;
                continue;
            }
            const dExt = Math.hypot(dr.x, dr.y - 0.35, dr.z) + dr.r;
            if (dExt > maxExtent) maxExtent = dExt;
            packedDrop.push(dr);
        }
        this.packedDroplets = packedDrop;
        this.dropletCount = packedDrop.length;

        // Expand bounding sphere to cover split lobes too
        if (this.splitAmount > 0.05) {
            const lExt = Math.hypot(this.pole2X, this.pole2Z) + this.body2R + 0.16;
            if (lExt > maxExtent) maxExtent = lExt;
        }

        this.boundCenterY = Math.max(0.22, this.bodyH * 0.85);
        this.boundRadius = Math.max(1.15, Math.min(2.35, maxExtent + 0.24));
    }

    /**
     * Find a candidate nucleation point inside the blob footprint that maximizes
     * minimum distance to all currently active spikes (real valley instability).
     */
    _findLowestDensitySpot(Hnorm) {
        const spawnR = Math.max(0.28, this.bodyR * (0.72 + 0.26 * Hnorm));
        let bestX = this.poleX + (Math.random() - 0.5) * 0.16;
        let bestZ = this.poleZ + (Math.random() - 0.5) * 0.16;
        let bestMinD = -1;

        const candidates = 16;
        for (let c = 0; c < candidates; c++) {
            // Bias slightly toward higher field near center while allowing wide spreading
            const r = Math.sqrt(Math.random()) * spawnR;
            const a = Math.random() * Math.PI * 2;
            const cx = this.poleX + Math.cos(a) * r;
            const cz = this.poleZ + Math.sin(a) * r;

            let minD = 99.0;
            for (let i = 0; i < MAX_SPIKES; i++) {
                const s = this.spikes[i];
                if (!s.active) continue;
                const d = Math.hypot(cx - s.x, cz - s.z);
                if (d < minD) minD = d;
            }
            if (minD > bestMinD) {
                bestMinD = minD;
                bestX = cx;
                bestZ = cz;
            }
        }
        return { x: bestX, z: bestZ };
    }

    getStats() {
        return {
            activeCount: this.activeCount,
            dropletCount: this.dropletCount,
            splitAmount: +this.splitAmount.toFixed(2),
            coilH: +this.coilH.toFixed(3),
            bodyR: +this.bodyR.toFixed(3),
            bodyH: +this.bodyH.toFixed(3)
        };
    }
}

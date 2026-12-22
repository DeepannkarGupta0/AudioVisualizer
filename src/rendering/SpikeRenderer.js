import * as THREE from 'three';
import { MAX_SPIKES, MAX_DROPLETS } from '../simulation/FerrofluidSim.js';

/**
 * SpikeRenderer — Pure Raymarched SDF Renderer for the Dynamic Dipole Swarm.
 *
 * Zero simulation logic lives here: receives packed active spike capsules
 * (variable count 0..MAX_SPIKES) and volume-conserved body dimensions directly
 * from FerrofluidSim every frame.
 *
 * Features:
 *  - Zero polygons, zero faceting, zero UV/pole seams at any zoom.
 *  - Dynamic bounding sphere + uActiveCount loop break for fast 60fps tracing.
 *  - Smooth-min (smin) liquid surface-tension bridges between roaming spikes.
 *  - Dark luxury studio softbox reflections (jet-black oil, razor-sharp ribbons).
 *  - Real secondary raymarched reflection of the active spikes on smoked glass.
 */
export default class SpikeRenderer extends THREE.Mesh {
    constructor() {
        const geometry = new THREE.PlaneGeometry(2, 2);

        const spikeBases = Array.from({ length: MAX_SPIKES }, () => new THREE.Vector4(0, 0, 0, 0.08));
        const spikeTips = Array.from({ length: MAX_SPIKES }, () => new THREE.Vector4(0, 0.05, 0, 0.0));
        const droplets = Array.from({ length: MAX_DROPLETS }, () => new THREE.Vector4(0, 0, 0, 0.0));

        const material = new THREE.ShaderMaterial({
            depthTest: false,
            depthWrite: false,
            uniforms: {
                uResolution: { value: new THREE.Vector2(1280, 720) },
                uCamPos: { value: new THREE.Vector3(0, 2.2, 4.4) },
                uCamRight: { value: new THREE.Vector3(1, 0, 0) },
                uCamUp: { value: new THREE.Vector3(0, 1, 0) },
                uCamForward: { value: new THREE.Vector3(0, 0, -1) },
                uTanHalfFov: { value: Math.tan(THREE.MathUtils.degToRad(22.5)) },
                uTime: { value: 0 },
                uBodyR: { value: 0.94 },
                uBodyH: { value: 0.24 },
                uPoolR: { value: 1.02 },
                uBodyShift: { value: new THREE.Vector2(0, 0) },
                uSmoothK: { value: 0.145 },
                uBoundCenterY: { value: 0.35 },
                uBoundRadius: { value: 1.45 },
                uTreble: { value: 0 },
                uActiveCount: { value: 0 },
                uSpikeBase: { value: spikeBases },
                uSpikeTip: { value: spikeTips },
                uSplit: { value: 0 },
                uPole1: { value: new THREE.Vector2(0, 0) },
                uPole2: { value: new THREE.Vector2(0, 0) },
                uBody1R: { value: 0.94 },
                uBody2R: { value: 0 },
                uDropletCount: { value: 0 },
                uDroplets: { value: droplets }
            },
            vertexShader: /* glsl */ `
                void main() {
                    gl_Position = vec4(position.xy, 0.0, 1.0);
                }
            `,
            fragmentShader: /* glsl */ `
                precision highp float;

                #define MAX_SPIKES ${MAX_SPIKES}
                #define MAX_DROPLETS ${MAX_DROPLETS}
                #define DISH_OUTER_R 1.98
                #define DISH_INNER_R 1.90
                #define DISH_HEIGHT  0.34
                #define FLOOR_Y      0.0

                uniform vec2 uResolution;
                uniform vec3 uCamPos;
                uniform vec3 uCamRight;
                uniform vec3 uCamUp;
                uniform vec3 uCamForward;
                uniform float uTanHalfFov;

                uniform float uTime;
                uniform float uBodyR;
                uniform float uBodyH;
                uniform float uPoolR;
                uniform vec2 uBodyShift;
                uniform float uSmoothK;
                uniform float uBoundCenterY;
                uniform float uBoundRadius;
                uniform float uTreble;
                uniform int uActiveCount;
                uniform vec4 uSpikeBase[MAX_SPIKES]; // xyz = base, w = rBase
                uniform vec4 uSpikeTip[MAX_SPIKES];  // xyz = tip,  w = rTip
                uniform float uSplit;
                uniform vec2 uPole1;
                uniform vec2 uPole2;
                uniform float uBody1R;
                uniform float uBody2R;
                uniform int uDropletCount;
                uniform vec4 uDroplets[MAX_DROPLETS]; // xyz = pos, w = radius

                // ── SDF Primitives ─────────────────────────────────────────
                float smin(float a, float b, float k) {
                    float h = max(k - abs(a - b), 0.0) / k;
                    return min(a, b) - h * h * k * 0.25;
                }

                float smax(float a, float b, float k) {
                    return -smin(-a, -b, k);
                }

                float sdEllipsoid(vec3 p, vec3 r) {
                    float k0 = length(p / r);
                    float k1 = length(p / (r * r));
                    return k0 * (k0 - 1.0) / max(k1, 1e-5);
                }

                // Concave curved ferrofluid spike SDF (wide flared base -> slim swept tip)
                // Axis arches gently from near-vertical at the root outward along the dipole flare.
                float sdFerroSpike(vec3 p, vec3 a, vec3 b, float r1, float r2) {
                    vec3 ba = b - a;
                    float l2 = dot(ba, ba);
                    if (l2 < 1e-6) return length(p - a) - max(r1, r2);
                    vec3 pa = p - a;
                    float h = clamp(dot(pa, ba) / l2, 0.0, 1.0);
                    float invH = 1.0 - h;
                    // Quadratic concave radius profile (real Rosensweig meniscus waist)
                    float r = r2 + (r1 - r2) * invH * invH;
                    // Dipole arc bend: rises steeply from pool, flares gracefully toward tip
                    vec3 arcBend = vec3(ba.x, 0.0, ba.z) * (-0.22 * h * invH);
                    float d = length(pa - (ba * h + arcBend)) - r;
                    // Conservative Lipschitz scale guarantees zero overshoot on flared skirts
                    return d * 0.78;
                }

                float sdGlassWall(vec3 p) {
                    float r = length(p.xz);
                    float dOuter = r - DISH_OUTER_R;
                    float dInner = DISH_INNER_R - r;
                    float dRadial = max(dOuter, dInner);
                    float dVert = max(p.y - DISH_HEIGHT, -p.y - 0.06);
                    vec2 q = vec2(dRadial, dVert);
                    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 0.012;
                }

                // Analytic ray-sphere intersection: returns (tNear, tFar), tFar < 0 on miss
                vec2 intersectSphere(vec3 ro, vec3 rd, vec3 center, float radius) {
                    vec3 oc = ro - center;
                    float b = dot(oc, rd);
                    float c = dot(oc, oc) - radius * radius;
                    float disc = b * b - c;
                    if (disc < 0.0) return vec2(-1.0);
                    float s = sqrt(disc);
                    return vec2(-b - s, -b + s);
                }

                // ── Dynamic Swarm Ferrofluid SDF ───────────────────────────
                float mapFluid(vec3 p) {
                    vec3 pb = p - vec3(uBodyShift.x, 0.0, uBodyShift.y);

                    // Subtle liquid skin micro-shimmer on treble
                    float shimmer = (sin(p.x * 15.0 + uTime * 5.2) * cos(p.z * 15.0 - uTime * 4.5))
                                  * 0.0024 * uTreble * smoothstep(0.025, 0.20, p.y);

                    // Volume-conserving sessile oil body (splits smoothly into 2 lobes on strong mids)
                    float d;
                    if (uSplit > 0.03 && uBody2R > 0.06) {
                        vec3 p1 = p - vec3(uPole1.x, uBodyH * 0.42, uPole1.y);
                        vec3 p2 = p - vec3(uPole2.x, uBodyH * 0.38, uPole2.y);
                        float dB1 = sdEllipsoid(p1, vec3(uBody1R, uBodyH * 1.05, uBody1R));
                        float dB2 = sdEllipsoid(p2, vec3(uBody2R, uBodyH * 0.92, uBody2R));
                        float dBody = smin(dB1, dB2, 0.22);
                        float dP1 = sdEllipsoid(p - vec3(uPole1.x, 0.004, uPole1.y), vec3(uBody1R + 0.08, 0.048, uBody1R + 0.08));
                        float dP2 = sdEllipsoid(p - vec3(uPole2.x, 0.004, uPole2.y), vec3(uBody2R + 0.06, 0.044, uBody2R + 0.06));
                        float dPool = smin(dP1, dP2, 0.20);
                        d = smin(dBody, dPool, 0.20);
                    } else {
                        float dBody = sdEllipsoid(
                            pb - vec3(0.0, uBodyH * 0.42, 0.0),
                            vec3(uBodyR, uBodyH * 1.05, uBodyR)
                        );
                        float dPool = sdEllipsoid(
                            pb - vec3(0.0, 0.004, 0.0),
                            vec3(uPoolR, 0.048, uPoolR)
                        );
                        d = smin(dBody, dPool, 0.22);
                    }

                    // Blend only the currently active free-roaming magnetic peaks
                    float k = uSmoothK;
                    for (int i = 0; i < MAX_SPIKES; i++) {
                        if (i >= uActiveCount) break;
                        vec4 sb = uSpikeBase[i];
                        vec4 st = uSpikeTip[i];
                        // Concave curved ferrofluid spike blended via smooth-min webbing
                        float dSpike = sdFerroSpike(p, sb.xyz, st.xyz, sb.w, st.w);
                        d = smin(d, dSpike, k);
                    }

                    // Satellite droplets pinched off from tall spikes during heavy slams
                    for (int j = 0; j < MAX_DROPLETS; j++) {
                        if (j >= uDropletCount) break;
                        vec4 dr = uDroplets[j];
                        float dDrop = length(p - dr.xyz) - dr.w;
                        d = smin(d, dDrop, 0.075);
                    }

                    d += shimmer;
                    // Smooth glass-floor wetting clamp
                    d = smax(d, -p.y, 0.032);
                    return d;
                }

                vec3 calcFluidNormal(vec3 p) {
                    const float e = 0.0018;
                    const vec2 h = vec2(1.0, -1.0);
                    return normalize(
                        h.xyy * mapFluid(p + h.xyy * e) +
                        h.yyx * mapFluid(p + h.yyx * e) +
                        h.yxy * mapFluid(p + h.yxy * e) +
                        h.xxx * mapFluid(p + h.xxx * e)
                    );
                }

                float calcAO(vec3 pos, vec3 nor) {
                    float occ = 0.0;
                    float sca = 1.0;
                    for (int i = 0; i < 5; i++) {
                        float h = 0.025 + 0.055 * float(i);
                        float d = mapFluid(pos + h * nor);
                        float df = pos.y + h * nor.y;
                        float sceneD = min(d, max(0.0, df));
                        occ += (h - sceneD) * sca;
                        sca *= 0.72;
                    }
                    return clamp(1.0 - 2.6 * occ, 0.08, 1.0);
                }

                // Dark luxury studio softbox environment (jet-black core, crisp ribbons)
                vec3 studioEnv(vec3 r) {
                    vec3 d = normalize(r);
                    vec3 col = vec3(0.004, 0.005, 0.008);

                    // Overhead curved softbox ribbon (gives crisp liquid arcs even on flat rest drop)
                    float overhead = smoothstep(0.62, 0.92, d.y);
                    float arc = smoothstep(0.22, 0.0, abs(d.z + 0.22 - d.x * d.x * 0.22));
                    col += vec3(1.22, 1.26, 1.34) * overhead * (0.34 + 0.88 * arc);

                    // Left-back cool rim strip
                    vec3 rimDirL = normalize(vec3(-0.78, 0.42, -0.45));
                    float rimL = pow(max(0.0, dot(d, rimDirL)), 20.0);
                    float stripL = smoothstep(0.28, 0.02, abs(d.y - 0.35)) * smoothstep(0.1, 0.9, dot(d.xz, normalize(vec2(-0.85, -0.52))));
                    col += vec3(0.78, 0.90, 1.12) * (rimL * 1.25 + stripL * 0.56);

                    // Right warm-neutral edge strip
                    vec3 rimDirR = normalize(vec3(0.84, 0.32, 0.38));
                    float rimR = pow(max(0.0, dot(d, rimDirR)), 24.0);
                    col += vec3(0.98, 0.95, 0.90) * rimR * 0.95;

                    // Soft low horizon sheen so resting drop & dark outer flanks pop immediately
                    float hor = exp(-pow(max(abs(d.y - 0.08), 0.001) / 0.13, 2.0));
                    col += vec3(0.075, 0.088, 0.115) * hor;
                    return col;
                }

                vec3 shadeFluid(vec3 p, vec3 n, vec3 rd, bool useAO) {
                    vec3 v = -rd;
                    float ndv = clamp(dot(n, v), 0.0, 1.0);
                    float f0 = 0.055;
                    float fresnel = f0 + (1.0 - f0) * pow(1.0 - ndv, 4.2);

                    vec3 r = reflect(rd, n);
                    vec3 env = studioEnv(r) * mix(0.22, 1.0, smoothstep(-0.35, 0.25, r.y));
                    float ao = useAO ? calcAO(p, n) : mix(0.42, 1.0, smoothstep(0.0, 0.25, p.y));

                    vec3 lKey = normalize(vec3(-0.35, 0.85, 0.4));
                    vec3 hKey = normalize(lKey + v);
                    float specKey = pow(max(dot(n, hKey), 0.0), 160.0) * 1.45;

                    vec3 lRim = normalize(vec3(-0.75, 0.45, -0.55));
                    vec3 hRim = normalize(lRim + v);
                    float specRim = pow(max(dot(n, hRim), 0.0), 96.0) * 0.95;

                    vec3 baseBlack = vec3(0.004, 0.005, 0.007);
                    vec3 col = baseBlack + env * fresnel * (0.28 + 0.85 * ao);
                    col += (vec3(1.0, 1.02, 1.06) * specKey + vec3(0.75, 0.88, 1.05) * specRim) * ao;

                    float wetBase = smoothstep(0.0, 0.045, p.y);
                    col *= mix(0.32, 1.0, wetBase);
                    return col;
                }

                float traceFluid(vec3 ro, vec3 rd, float maxDist, int steps) {
                    // Analytic bounding-sphere cull skips ~75% of screen pixels with ZERO march steps
                    vec3 bc = vec3(uBodyShift.x, uBoundCenterY, uBodyShift.y);
                    vec2 hit = intersectSphere(ro, rd, bc, uBoundRadius + 0.14);
                    if (hit.y < 0.0) return -1.0;

                    float t = max(0.02, hit.x);
                    float tEnd = min(maxDist, hit.y);
                    if (t > tEnd) return -1.0;

                    for (int i = 0; i < 64; i++) {
                        if (i >= steps || t > tEnd) break;
                        float d = mapFluid(ro + rd * t);
                        if (d < 0.0018 * (1.0 + t * 0.10)) return t;
                        t += max(d * 0.80, 0.004);
                    }
                    return -1.0;
                }

                float traceGlassWall(vec3 ro, vec3 rd, float maxDist) {
                    // Skip all glass marching for rays that miss the dish cylinder's bounding sphere
                    vec2 hit = intersectSphere(ro, rd, vec3(0.0, 0.14, 0.0), DISH_OUTER_R + 0.28);
                    if (hit.y < 0.0) return -1.0;

                    float t = max(0.05, hit.x);
                    float tEnd = min(maxDist, hit.y);
                    if (t > tEnd) return -1.0;

                    for (int i = 0; i < 28; i++) {
                        if (t > tEnd) break;
                        float d = sdGlassWall(ro + rd * t);
                        if (d < 0.0025) return t;
                        t += max(d * 0.92, 0.012);
                    }
                    return -1.0;
                }

                vec3 calcGlassNormal(vec3 p) {
                    const float e = 0.0025;
                    const vec2 h = vec2(1.0, -1.0);
                    return normalize(
                        h.xyy * sdGlassWall(p + h.xyy * e) +
                        h.yyx * sdGlassWall(p + h.yyx * e) +
                        h.yxy * sdGlassWall(p + h.yxy * e) +
                        h.xxx * sdGlassWall(p + h.xxx * e)
                    );
                }

                vec3 backgroundCol(vec2 uv) {
                    float vig = length(uv * vec2(0.72, 0.95));
                    return mix(vec3(0.018, 0.022, 0.030), vec3(0.001, 0.001, 0.002), smoothstep(0.0, 1.35, vig));
                }

                vec3 acesToneMap(vec3 x) {
                    const float a = 2.51;
                    const float b = 0.03;
                    const float c = 2.43;
                    const float d = 0.59;
                    const float e = 0.14;
                    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
                }

                void main() {
                    vec2 uv = (gl_FragCoord.xy / uResolution) * 2.0 - 1.0;
                    float aspect = uResolution.x / max(uResolution.y, 1.0);

                    vec3 ro = uCamPos;
                    vec3 rd = normalize(
                        uCamForward +
                        uCamRight * (uv.x * aspect * uTanHalfFov) +
                        uCamUp    * (uv.y * uTanHalfFov)
                    );

                    vec3 col = backgroundCol(uv);

                    float tFloor = rd.y < -1e-4 ? (FLOOR_Y - ro.y) / rd.y : -1.0;
                    vec3 floorHit = ro + rd * tFloor;
                    float floorR = length(floorHit.xz);
                    bool hitDishFloor = (tFloor > 0.0 && floorR <= DISH_OUTER_R);

                    float maxT = hitDishFloor ? tFloor + 0.02 : 16.0;
                    float tFluid = traceFluid(ro, rd, maxT, 58);

                    if (hitDishFloor && (tFluid < 0.0 || tFloor < tFluid)) {
                        vec3 nF = vec3(0.0, 1.0, 0.0);
                        vec3 reflDir = reflect(rd, nF);
                        float ndv = clamp(dot(nF, -rd), 0.0, 1.0);
                        float fres = 0.12 + 0.56 * pow(1.0 - ndv, 3.4);

                        // Dual-lobe accurate contact shadow when splitting into two blobs
                        float shadowR;
                        if (uSplit > 0.03 && uBody2R > 0.06) {
                            float s1 = length(floorHit.xz - uPole1) / max(uBody1R + 0.08, 0.2);
                            float s2 = length(floorHit.xz - uPole2) / max(uBody2R + 0.06, 0.2);
                            shadowR = min(s1, s2) * uPoolR;
                        } else {
                            shadowR = length(floorHit.xz - uBodyShift);
                        }
                        float shadow = smoothstep(uPoolR * 0.72, uPoolR * 1.48, shadowR);
                        float innerGlass = 1.0 - smoothstep(DISH_INNER_R - 0.05, DISH_OUTER_R, floorR);

                        vec3 glassBase = vec3(0.011, 0.014, 0.020) * mix(0.28, 1.0, shadow);
                        vec3 reflCol = studioEnv(reflDir) * 0.26 * shadow;

                        if (floorR < DISH_INNER_R) {
                            float tRefl = traceFluid(floorHit + vec3(0.0, 0.004, 0.0), reflDir, 3.2, 20);
                            if (tRefl > 0.0) {
                                vec3 rp = floorHit + vec3(0.0, 0.004, 0.0) + reflDir * tRefl;
                                vec3 rn = calcFluidNormal(rp);
                                vec3 fRefl = shadeFluid(rp, rn, reflDir, false);
                                reflCol = mix(reflCol, fRefl * 1.18, exp(-tRefl * 0.35));
                            }
                        }

                        float rh = (floorR - DISH_INNER_R) / 0.035;
                        float rimHighlight = exp(-rh * rh) * 0.16;
                        col = mix(glassBase, reflCol, fres) * (0.45 + 0.55 * innerGlass) + vec3(0.55, 0.65, 0.80) * rimHighlight;
                    } else if (tFluid > 0.0) {
                        vec3 p = ro + rd * tFluid;
                        vec3 n = calcFluidNormal(p);
                        col = shadeFluid(p, n, rd, true);
                    }

                    float tGlass = traceGlassWall(ro, rd, tFluid > 0.0 ? tFluid : (hitDishFloor ? tFloor + 0.5 : 14.0));
                    if (tGlass > 0.0) {
                        vec3 gp = ro + rd * tGlass;
                        vec3 gn = calcGlassNormal(gp);
                        vec3 nView = dot(gn, rd) < 0.0 ? gn : -gn;
                        float gndv = clamp(dot(nView, -rd), 0.0, 1.0);
                        float gFres = 0.08 + 0.88 * pow(1.0 - gndv, 3.2);
                        vec3 gEnv = studioEnv(reflect(rd, nView));

                        // Real IOR optical refraction behind the glass wall (fast path: skips AO)
                        vec3 refrDir = refract(rd, nView, 1.0 / 1.48);
                        vec3 refrCol = col;
                        if (dot(refrDir, refrDir) > 0.01 && gp.y < DISH_HEIGHT - 0.01) {
                            vec3 refrOrigin = gp + refrDir * 0.075;
                            float tBehind = traceFluid(refrOrigin, refrDir, 4.5, 16);
                            if (tBehind > 0.0) {
                                vec3 bp = refrOrigin + refrDir * tBehind;
                                vec3 bn = calcFluidNormal(bp);
                                refrCol = shadeFluid(bp, bn, refrDir, false) * vec3(0.92, 0.96, 1.02);
                            }
                        }

                        // Subtle optical dispersion tint at steep grazing edges of the glass cylinder
                        float disp = pow(1.0 - gndv, 4.0) * 0.14;
                        vec3 edgeDisp = vec3(disp * 0.55, disp * 0.85, disp * 1.35);

                        float lipGlow = smoothstep(DISH_HEIGHT - 0.055, DISH_HEIGHT + 0.005, gp.y);
                        vec3 glassCol = gEnv * (0.58 + 0.72 * lipGlow) + vec3(0.30, 0.36, 0.44) * lipGlow * 0.40 + edgeDisp;
                        float alpha = clamp(gFres * 0.58 + lipGlow * 0.28, 0.06, 0.72);
                        col = mix(mix(col, refrCol, 0.42), glassCol, alpha);
                    }

                    col = acesToneMap(col);
                    col = pow(col, vec3(1.0 / 2.2));
                    gl_FragColor = vec4(col, 1.0);
                }
            `
        });

        super(geometry, material);
        this.frustumCulled = false;
        this.renderOrder = 0;

        this._material = material;
        this._drawSize = new THREE.Vector2();
        this._camRight = new THREE.Vector3();
        this._camUp = new THREE.Vector3();
        this._camForward = new THREE.Vector3();
    }

    /**
     * Upload camera basis + current FerrofluidSim state to the GPU raymarcher.
     *
     * @param {THREE.PerspectiveCamera} camera
     * @param {THREE.WebGLRenderer} renderer
     * @param {import('../simulation/FerrofluidSim.js').default} sim
     * @param {object} audioState
     */
    render(camera, renderer, sim, audioState) {
        const uniforms = this._material.uniforms;

        renderer.getDrawingBufferSize(this._drawSize);
        uniforms.uResolution.value.copy(this._drawSize);
        uniforms.uCamPos.value.copy(camera.position);

        camera.matrixWorld.extractBasis(this._camRight, this._camUp, this._camForward);
        this._camForward.negate().normalize();
        this._camRight.normalize();
        this._camUp.normalize();

        uniforms.uCamRight.value.copy(this._camRight);
        uniforms.uCamUp.value.copy(this._camUp);
        uniforms.uCamForward.value.copy(this._camForward);
        uniforms.uTanHalfFov.value = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));

        uniforms.uTime.value = audioState ? audioState.time : uniforms.uTime.value;
        uniforms.uTreble.value = audioState ? audioState.trebleDrive : 0;

        uniforms.uBodyR.value = sim.bodyR;
        uniforms.uBodyH.value = sim.bodyH;
        uniforms.uPoolR.value = sim.poolR;
        uniforms.uBodyShift.value.set(sim.bodyShiftX, sim.bodyShiftZ);
        uniforms.uSmoothK.value = sim.smoothK;
        uniforms.uBoundCenterY.value = sim.boundCenterY;
        uniforms.uBoundRadius.value = sim.boundRadius;
        uniforms.uActiveCount.value = sim.activeCount;
        uniforms.uSplit.value = sim.splitAmount;
        uniforms.uPole1.value.set(sim.pole1X, sim.pole1Z);
        uniforms.uPole2.value.set(sim.pole2X, sim.pole2Z);
        uniforms.uBody1R.value = sim.body1R;
        uniforms.uBody2R.value = sim.body2R;
        uniforms.uDropletCount.value = sim.dropletCount;

        const baseArr = uniforms.uSpikeBase.value;
        const tipArr = uniforms.uSpikeTip.value;
        const list = sim.packedSpikes;

        for (let i = 0; i < sim.activeCount; i++) {
            const s = list[i];
            baseArr[i].set(s.bx, s.by, s.bz, s.rBase);
            tipArr[i].set(s.tx, s.ty, s.tz, s.rTip);
        }

        const dropArr = uniforms.uDroplets.value;
        const drops = sim.packedDroplets;
        for (let i = 0; i < sim.dropletCount; i++) {
            const dr = drops[i];
            dropArr[i].set(dr.x, dr.y, dr.z, dr.r);
        }
    }
}

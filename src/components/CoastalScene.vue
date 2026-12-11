<template>
  <div ref="container" class="coastal-scene" aria-hidden="true"></div>
  <div class="scene-controls">
    <div v-if="panelOpen" id="scene-controls-panel" class="scene-controls__panel">
      <label class="scene-controls__row">
        <span class="scene-controls__label">Theme</span>
        <select
          class="scene-controls__select"
          aria-label="Color theme"
          :value="theme"
          @change="applyTheme($event.target.value)"
        >
          <option v-for="opt in THEME_OPTIONS" :key="opt.id" :value="opt.id">{{ opt.label }}</option>
        </select>
      </label>
      <label class="scene-controls__row">
        <span class="scene-controls__label">Ship</span>
        <select
          v-model="shipType"
          class="scene-controls__select"
          aria-label="Ship model"
        >
          <option v-for="opt in SHIP_OPTIONS" :key="opt.id" :value="opt.id">{{ opt.label }}</option>
        </select>
      </label>
      <label class="scene-controls__row">
        <span class="scene-controls__label">Waves</span>
        <input
          v-model.number="waveStrength"
          type="range"
          min="0"
          max="10"
          step="0.05"
          aria-label="Wave strength"
        />
        <output class="scene-controls__value">{{ waveStrength.toFixed(1) }}x</output>
      </label>
      <label class="scene-controls__row">
        <span class="scene-controls__label">Glow</span>
        <input
          v-model.number="glowLevel"
          type="range"
          min="0"
          max="4"
          step="0.05"
          aria-label="Glow level"
          :disabled="LOW_POWER"
          :title="LOW_POWER ? 'Glow is disabled on low-power devices' : ''"
        />
        <output class="scene-controls__value">{{ glowLevel.toFixed(1) }}x</output>
      </label>
    </div>
    <button
      type="button"
      class="scene-controls__toggle"
      :aria-expanded="panelOpen"
      aria-controls="scene-controls-panel"
      aria-label="Scene settings"
      title="Scene settings"
      @click="panelOpen = !panelOpen"
    >
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
        <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
        <circle cx="15" cy="7" r="2" />
        <circle cx="9" cy="17" r="2" />
      </svg>
    </button>
  </div>
</template>

<script setup>
import { onMounted, onBeforeUnmount, ref, watch } from 'vue'
import * as THREE from 'three'
import { Water } from 'three/examples/jsm/objects/Water.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { generateArchipelagoGrid } from '../lib/archipelago.js'
import {
  COLORS,
  additiveBasic,
  additiveLine,
  dashedLine,
  setSegment,
  buildRadioTower,
  buildPulseRing,
  buildFixedWingUAV,
  buildSensorCone,
  buildStarField,
  buildVesselModel,
  hasOceanSledTemplate,
  loadOceanSledTemplate,
  buildOceanSledModel
} from '../lib/tacticalAssets.js'
import { SCENE, theme, THEME_OPTIONS, applyTheme, onThemeChange } from '../lib/themes.js'

const props = defineProps({
  scrollProgress: { type: Number, default: 0 },
  activeSection: { type: Number, default: 0 },
  linkMode: { type: String, default: 'nominal' } // 'nominal' | 'contested' | 'resync'
})

const emit = defineEmits(['telemetry'])

const container = ref(null)

// Wave strength multiplier (1 = the original look). Bind to a control to adjust live.
const waveStrength = ref(1.5)
const BASE_DISTORTION = 3.0
function applyWaveStrength() {
  const u = g.water?.material.uniforms
  if (!u) return
  u.waveStrength.value = waveStrength.value
  u.distortionScale.value = BASE_DISTORTION * waveStrength.value
}
watch(waveStrength, applyWaveStrength)

// Glow multiplier on the bloom pass (1 = the original strength)
const glowLevel = ref(0.7)
const BASE_BLOOM_STRENGTH = 0.44
function applyGlow() {
  if (g.bloom) g.bloom.strength = BASE_BLOOM_STRENGTH * glowLevel.value
}
watch(glowLevel, applyGlow)

const panelOpen = ref(false)

const SHIP_OPTIONS = [
  { id: 'oceansled', label: 'OceanSled' },
  { id: 'procgen', label: 'Procedural USV' }
]
const shipType = ref('oceansled')

const TARGET_SIZE = 440
const WATER_EXTENT = 48000
const EXAGGERATION = 1.95
const DEFAULT_SEED = 4917

// Terrain is cut exactly at sea level, so the shoreline comes from the clip plane rather
// than from a depth-buffer contest with the water (which shimmers at low camera angles).
const SEA_LEVEL_CLIP = [new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)]
// Fraction of view distance the wireframe grid is drawn toward the camera so its lines
// sit on top of the terrain fill. polygonOffset cannot do this: it does not apply to lines.
const GRID_DEPTH_PULL = 0.005

// Hypsometric ramp (trench -> shoreline contour -> crests) comes from the active theme
function terrainStops() {
  return SCENE.terrain
}

// Camera tour across the 6 sections: one continuous orbit in a single direction,
// descending from a high overview to sea level. World is 440 units square, terrain
// peaks near 38 units; the strait runs north-south between x = -50 and 40, big
// island to the west, sun glow on the northern horizon (-z).
// az: bearing of the camera from CAMERA_ORBIT_CENTER in degrees (0 = south, +z;
// 90 = east). Bearing and height step evenly at a fixed radius, so the rotation
// never reverses and every section covers the same distance (~83 units).
const CAMERA_ORBIT_CENTER = new THREE.Vector3(-8, 0, 0)
const CAMERA_WAYPOINTS = [
  // 0: Hero — due east, looking across the islands to the strait
  { az: 90, radius: 258, height: 115, target: [0, 0, 0] },
  // 1: Thesis — east by south, both radio masts in view
  { az: 72, radius: 258, height: 96, target: [0, 4, -20] },
  // 2: Autonomous Perception — east-south-east, across the islands to the overwatch UAV
  { az: 54, radius: 258, height: 77, target: [-20, 18, -5] },
  // 3: Edge-to-Cloud Intelligence — south-east, both relay ridges spread across the frame
  { az: 36, radius: 258, height: 58, target: [0, 8, -40] },
  // 4: Missions & Proving Grounds — south-south-east at low altitude for the scout and C-UAV mast
  { az: 18, radius: 258, height: 39, target: [10, 16, -15] },
  // 5: Briefing / Contact — down at sea level at the strait mouth, looking north to the horizon glow
  { az: 0, radius: 258, height: 20, target: [-14, 8, 0] }
]

// Uniform Catmull-Rom keeps evenly spaced bearings linear, so the orbit is monotonic
const camOrbitSpline = new THREE.CatmullRomCurve3(
  CAMERA_WAYPOINTS.map((w) => new THREE.Vector3(THREE.MathUtils.degToRad(w.az), w.radius, w.height)),
  false,
  'catmullrom',
  0.5
)
const camOrbitSample = new THREE.Vector3()

// Hard caps on camera motion, however fast the page is scrolled
const MAX_CAM_SPEED = 70 // world units per second
const MAX_CAM_TURN = THREE.MathUtils.degToRad(28) // view rotation, radians per second
const camPrevPos = new THREE.Vector3()
const camProbeA = new THREE.Vector3()
const camProbeB = new THREE.Vector3()
const camStep = new THREE.Vector3()
const camWantDir = new THREE.Vector3()
const camTurn = new THREE.Quaternion()
const camNoTurn = new THREE.Quaternion()

// Tour position (0..1) to camera position, without touching the camera goal
function orbitPosAt(u, out) {
  const { x: az, y: radius, z: height } = camOrbitSpline.getPoint(Math.min(1, Math.max(0, u)), camOrbitSample)
  return out.set(
    CAMERA_ORBIT_CENTER.x + Math.sin(az) * radius,
    height,
    CAMERA_ORBIT_CENTER.z + Math.cos(az) * radius
  )
}

// Advance camProgress toward the scroll position, no faster than MAX_CAM_SPEED along the path
function advanceCamProgress(goalU, delta) {
  const gap = goalU - g.camProgress
  if (Math.abs(gap) < 1e-6) {
    g.camProgress = goalU
    return
  }
  const probe = Math.sign(gap) * Math.min(Math.abs(gap), 0.002)
  const unitsPerU =
    orbitPosAt(g.camProgress + probe, camProbeB).distanceTo(orbitPosAt(g.camProgress, camProbeA)) /
    Math.abs(probe)
  const maxDu = (MAX_CAM_SPEED * delta) / Math.max(unitsPerU, 1e-3)
  g.camProgress += Math.sign(gap) * Math.min(Math.abs(gap), maxDu)
}

const camTargetSpline = new THREE.CatmullRomCurve3(
  CAMERA_WAYPOINTS.map((w) => new THREE.Vector3(...w.target)),
  false,
  'centripetal',
  0.5
)

const cA = new THREE.Color()
const cB = new THREE.Color()
function colorAt(t, out) {
  t = Math.min(1, Math.max(0, t))
  const stops = terrainStops()
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const a = stops[i - 1]
      const b = stops[i]
      const f = (t - a[0]) / (b[0] - a[0])
      return out.copy(cA.setHex(a[1])).lerp(cB.setHex(b[1]), f)
    }
  }
  return out.setHex(stops[stops.length - 1][1])
}

// North Pacific abyssal maritime night-to-horizon backdrop in Shift Coastal blues
function makeMaritimeBackdrop() {
  const c = document.createElement('canvas')
  c.width = 16
  c.height = 512
  const ctx = c.getContext('2d')
  const grad = ctx.createLinearGradient(0, 0, 0, 512)
  ;[0.0, 0.38, 0.64, 0.82, 0.93, 1.0].forEach((stop, i) => grad.addColorStop(stop, SCENE.sky[i]))
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, 16, 512)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

// Understated coastal cyan-blue atmospheric horizon glow disc
function makeHorizonDiscTexture() {
  const s = 256
  const c = document.createElement('canvas')
  c.width = c.height = s
  const ctx = c.getContext('2d')
  const grad = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2)
  const [hc, hm, he] = SCENE.horizon
  grad.addColorStop(0.0, `rgba(${hc.join(', ')}, 0.30)`)
  grad.addColorStop(0.38, `rgba(${hm.join(', ')}, 0.18)`)
  grad.addColorStop(0.72, `rgba(${he.join(', ')}, 0.10)`)
  grad.addColorStop(1.0, `rgba(${he.join(', ')}, 0)`)
  ctx.fillStyle = grad
  ctx.beginPath()
  ctx.arc(s / 2, s / 2, s / 2, 0, Math.PI * 2)
  ctx.fill()

  ctx.globalCompositeOperation = 'destination-out'
  const bands = [
    [152, 3],
    [166, 4],
    [182, 5],
    [200, 7],
    [220, 10],
    [243, 14]
  ]
  for (const [y, h] of bands) ctx.fillRect(0, y, s, h)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function generateWaterNormals(size = 512) {
  const N = size
  const h = new Float32Array(N * N)
  // Spectral synthesis: many random-phase waves with a k^-1.4 amplitude falloff.
  // Integer wave vectors keep the texture tileable; random directions and phases
  // with a loose wind bias avoid the regular lattice a few sines produce.
  let seed = 1337
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
  const windAngle = 0.6
  const waves = []
  for (let i = 0; i < 90; i++) {
    const k = 2 + Math.pow(rnd(), 1.6) * 54
    // Wind-biased direction, with some spread into cross-seas
    const spread = (rnd() + rnd() + rnd() - 1.5) * 1.5
    const ang = windAngle + spread
    const fx = Math.round(Math.cos(ang) * k) || 1
    const fy = Math.round(Math.sin(ang) * k) || 1
    const kk = Math.hypot(fx, fy)
    waves.push({ fx, fy, a: Math.pow(kk, -1.4) * (0.6 + rnd() * 0.8), p: rnd() * Math.PI * 2 })
  }
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = (x / N) * Math.PI * 2
      const v = (y / N) * Math.PI * 2
      let s = 0
      for (const w of waves) s += w.a * Math.sin(w.fx * u + w.fy * v + w.p)
      h[y * N + x] = s
    }
  }
  const data = new Uint8Array(N * N * 4)
  const idx = (x, y) => ((y + N) % N) * N + ((x + N) % N)
  const strength = 3
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const dx = (h[idx(x + 1, y)] - h[idx(x - 1, y)]) * strength
      const dy = (h[idx(x, y + 1)] - h[idx(x, y - 1)]) * strength
      let nx = -dx
      let ny = -dy
      let nz = 1
      const len = Math.hypot(nx, ny, nz)
      nx /= len
      ny /= len
      nz /= len
      const o = (y * N + x) * 4
      data[o] = (nx * 0.5 + 0.5) * 255
      data[o + 1] = (ny * 0.5 + 0.5) * 255
      data[o + 2] = (nz * 0.5 + 0.5) * 255
      data[o + 3] = 255
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.needsUpdate = true
  return tex
}

const g = {
  renderer: null,
  composer: null,
  bloom: null,
  scene: null,
  camera: null,
  water: null,
  bgTex: null,
  horizonSprite: null,
  terrain: null,
  grid: null,
  overlayGroup: null,
  vesselGroup: null,
  vesselSlot: null,
  radarSweep: null,
  sonarCone: null,
  hazardPing: null,
  darkContact: null,
  opticalCueLine: null,
  aisContact: null,
  syncArcs: [],
  towers: [],
  backhaul: [],
  tideLines: [],
  air: null,
  stars: null,
  wakeLine: null,
  wakePoints: [],
  patrolCurve: null,
  gridData: null,
  scale: 1,
  planeWidth: TARGET_SIZE,
  planeDepth: TARGET_SIZE,
  camCurrentPos: new THREE.Vector3(205, 116, 285),
  camCurrentTarget: new THREE.Vector3(-8, 12, -18),
  camGoalPos: new THREE.Vector3(205, 116, 285),
  camGoalTarget: new THREE.Vector3(-8, 12, -18),
  smoothScroll: 0,
  camProgress: 0, // camera's own position along the tour, speed-capped behind smoothScroll
  camLookDir: new THREE.Vector3(0, 0, -1),
  scrollVelocity: 0,
  clockTime: 0,
  telemetryTimer: 0,
  paused: false,
  raf: 0,
  last: 0,
  ro: null
}

function normToWorld(xn, zn, yMeters = 0) {
  return new THREE.Vector3(
    xn * (g.planeWidth * 0.5),
    yMeters * g.scale * EXAGGERATION,
    zn * (g.planeDepth * 0.5)
  )
}

function sampleHeightAtNorm(xn, zn) {
  if (!g.gridData) return 0
  const { heights, width, height } = g.gridData
  const fx = Math.min(width - 1, Math.max(0, ((xn + 1) * 0.5) * (width - 1)))
  const fz = Math.min(height - 1, Math.max(0, ((zn + 1) * 0.5) * (height - 1)))
  const ix = Math.round(fx)
  const iz = Math.round(fz)
  return heights[iz * width + ix]
}

let shipLoadToken = 0

function clearVesselSlot() {
  if (!g.vesselSlot) return
  g.vesselSlot.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose()
    if (obj.material) {
      if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose())
      else obj.material.dispose()
    }
  })
  g.vesselSlot.clear()
}

function mountActiveShip() {
  const slot = g.vesselSlot
  if (!slot) return
  const token = ++shipLoadToken
  clearVesselSlot()

  if (shipType.value === 'procgen') {
    const model = buildVesselModel()
    model.scale.setScalar(1.2)
    slot.add(model)
    return
  }

  if (hasOceanSledTemplate()) {
    const model = buildOceanSledModel()
    model.scale.setScalar(1.2)
    slot.add(model)
    return
  }

  loadOceanSledTemplate()
    .then((tpl) => {
      if (token !== shipLoadToken || g.vesselSlot !== slot) return
      const model = buildOceanSledModel(tpl)
      model.scale.setScalar(1.2)
      slot.add(model)
    })
    .catch(() => {
      if (token !== shipLoadToken || g.vesselSlot !== slot) return
      const model = buildVesselModel()
      model.scale.setScalar(1.2)
      slot.add(model)
    })
}
watch(shipType, mountActiveShip)

function disposeOverlays() {
  shipLoadToken++
  if (!g.overlayGroup) return
  g.overlayGroup.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose()
    if (obj.material) {
      if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose())
      else obj.material.dispose()
    }
  })
  g.scene.remove(g.overlayGroup)
  g.overlayGroup = null
  g.vesselGroup = null
  g.vesselSlot = null
  g.syncArcs = []
  g.towers = []
  g.tideLines = []
  g.backhaul = []
  g.air = null
}

function buildTacticalOverlays() {
  disposeOverlays()
  const group = new THREE.Group()

  // 1. Patrol spline for the autonomous surface vessel
  const pts = g.gridData.patrolWaypoints.map((p) => normToWorld(p.xn, p.zn, 0.7))
  g.patrolCurve = new THREE.CatmullRomCurve3(pts, true, 'catmullrom', 0.5)

  // 2. Autonomous surface vessel model (OceanSled GLB by default, switchable in settings)
  const vesselGroup = new THREE.Group()
  const vesselSlot = new THREE.Group()
  vesselGroup.add(vesselSlot)
  g.vesselSlot = vesselSlot
  mountActiveShip()

  for (const radius of [18, 36]) {
    const ringGeo = new THREE.RingGeometry(radius - 0.32, radius, 64)
    ringGeo.rotateX(-Math.PI / 2)
    const ringMat = new THREE.MeshBasicMaterial({
      color: COLORS.cyan,
      transparent: true,
      opacity: radius === 18 ? 0.32 : 0.16,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    })
    vesselGroup.add(new THREE.Mesh(ringGeo, ringMat))
  }

  const sweepGeo = new THREE.CircleGeometry(36, 28, 0, Math.PI * 0.28)
  sweepGeo.rotateX(-Math.PI / 2)
  const sweepMat = new THREE.MeshBasicMaterial({
    color: COLORS.cyan,
    transparent: true,
    opacity: 0.15,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  })
  const radarSweep = new THREE.Mesh(sweepGeo, sweepMat)
  radarSweep.position.y = 0.25
  vesselGroup.add(radarSweep)
  g.radarSweep = radarSweep

  // Forward-looking sensor FOV wedge. After rotateX(-PI/2) a circle angle of -PI/2
  // maps to +Z, which is the bow (lookAt() aims +Z along the patrol track).
  const FOV_HALF = Math.PI * 0.16
  const FOV_RANGE = 30
  const fovStart = -Math.PI / 2 - FOV_HALF
  const sonarGeo = new THREE.CircleGeometry(FOV_RANGE, 24, fovStart, FOV_HALF * 2)
  sonarGeo.rotateX(-Math.PI / 2)
  const sonarCone = new THREE.Mesh(sonarGeo, additiveBasic(COLORS.green, 0.16))
  sonarCone.position.y = 0.2
  const fovEdge = [new THREE.Vector3()]
  for (let i = 0; i <= 24; i++) {
    const a = fovStart + (i / 24) * FOV_HALF * 2
    fovEdge.push(new THREE.Vector3(Math.cos(a) * FOV_RANGE, 0, -Math.sin(a) * FOV_RANGE))
  }
  fovEdge.push(new THREE.Vector3())
  sonarCone.add(
    new THREE.Line(new THREE.BufferGeometry().setFromPoints(fovEdge), additiveLine(COLORS.green, 0.55))
  )
  vesselGroup.add(sonarCone)
  g.sonarCone = sonarCone

  group.add(vesselGroup)
  g.vesselGroup = vesselGroup

  const wakeMax = 38
  g.wakePoints = Array.from({ length: wakeMax }, () => pts[0].clone())
  const wakeGeo = new THREE.BufferGeometry().setFromPoints(g.wakePoints)
  const wakeMat = new THREE.LineBasicMaterial({
    color: COLORS.cyan,
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending
  })
  const wakeLine = new THREE.Line(wakeGeo, wakeMat)
  group.add(wakeLine)
  g.wakeLine = wakeLine

  // 3. Submerged uncharted hazard sonar ping ring
  const hz = g.gridData.markers.submergedHazard
  const hzPos = normToWorld(hz.xn, hz.zn, 0.35)
  const hzGeo = new THREE.RingGeometry(3.2, 4.2, 32)
  hzGeo.rotateX(-Math.PI / 2)
  const hzMat = new THREE.MeshBasicMaterial({
    color: COLORS.amber,
    transparent: true,
    opacity: 0.58,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  })
  const hazardPing = new THREE.Mesh(hzGeo, hzMat)
  hazardPing.position.copy(hzPos)
  group.add(hazardPing)
  g.hazardPing = hazardPing

  // 4. Cooperative AIS-paired vessel contact
  const aisGeo = new THREE.RingGeometry(2.0, 2.8, 4)
  aisGeo.rotateX(-Math.PI / 2)
  const aisMesh = new THREE.Mesh(
    aisGeo,
    new THREE.MeshBasicMaterial({
      color: COLORS.green,
      transparent: true,
      opacity: 0.82,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending
    })
  )
  group.add(aisMesh)
  g.aisContact = aisMesh

  // 5. Unidentified "Dark Contact" in tactical maritime alert coral (#ff5d5d) + optical cue line
  const darkGeo = new THREE.RingGeometry(2.4, 3.3, 4)
  darkGeo.rotateX(-Math.PI / 2)
  const darkMesh = new THREE.Mesh(
    darkGeo,
    new THREE.MeshBasicMaterial({
      color: COLORS.coral,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending
    })
  )
  group.add(darkMesh)
  g.darkContact = darkMesh

  const cueGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(),
    new THREE.Vector3()
  ])
  const cueMat = new THREE.LineBasicMaterial({
    color: COLORS.coral,
    transparent: true,
    opacity: 0.52,
    blending: THREE.AdditiveBlending
  })
  const cueLine = new THREE.Line(cueGeo, cueMat)
  group.add(cueLine)
  g.opticalCueLine = cueLine

  // 5b. Tide lines: offshore depth contours around every island, pulsing toward the beach
  // Low-power devices keep only the two rings nearest the shore
  const tideLevels = LOW_POWER ? TIDE_LEVELS.slice(-2) : TIDE_LEVELS
  tideLevels.forEach((level, k) => {
    const geo = buildContourGeometry(level, 0.18 + k * 0.01)
    const line = new THREE.LineSegments(geo, additiveLine(COLORS.ice, 0.4))
    line.frustumCulled = false
    group.add(line)
    g.tideLines.push(line)
  })

  // 6. Coastal radio towers: edge-to-cloud relays plus extra masts on the high ground
  const relaySites = g.gridData.markers.edgeRelays.map((r) => ({ ...r, relay: true }))
  const sites = [...relaySites, ...findTowerSites(1, relaySites)]
  sites.forEach((site, idx) => {
    const hMeters = Math.max(12, sampleHeightAtNorm(site.xn, site.zn))
    const base = normToWorld(site.xn, site.zn, hMeters - 6)
    const tower = buildRadioTower(15)
    tower.group.position.copy(base)
    group.add(tower.group)
    const top = base.clone().add(tower.top)

    const pulses = [0].map(() => {
      const ring = buildPulseRing(COLORS.cyan, 0.4)
      ring.position.copy(top)
      group.add(ring)
      return ring
    })
    g.towers.push({ top, beacon: tower.beacon, pulses, phase: idx * 0.37, extra: !site.relay })

    if (site.relay) {
      const arcPts = Array.from({ length: 24 }, () => top.clone())
      const arcLine = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(arcPts),
        additiveLine(COLORS.steel, 0.36)
      )
      group.add(arcLine)
      g.syncArcs.push({ line: arcLine, anchor: top })
    }
  })

  // Tower-to-tower backhaul arcs, chained by bearing from the centre
  const ring = [...g.towers].sort(
    (a, b) => Math.atan2(a.top.z, a.top.x) - Math.atan2(b.top.z, b.top.x)
  )
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i].top
    const b = ring[(i + 1) % ring.length].top
    const pts = []
    for (let k = 0; k <= 32; k++) {
      const u = k / 32
      pts.push(new THREE.Vector3().lerpVectors(a, b, u).setY(a.y + (b.y - a.y) * u + Math.sin(u * Math.PI) * 22))
    }
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), additiveLine(COLORS.steel, 0.22))
    group.add(line)
    g.backhaul.push(line)
  }

  buildAirLayer(group)

  g.scene.add(group)
  g.overlayGroup = group
}

// Depth contours in metres, farthest offshore first
const TIDE_LEVELS = [-18, -11, -6, -2.5]

// Marching squares over the heightmap at one depth; returns line segments at water level.
function buildContourGeometry(level, yWorld) {
  const { heights, width, height } = g.gridData
  const out = []
  const sx = (i) => ((i / (width - 1)) * 2 - 1) * g.planeWidth * 0.5
  const sz = (j) => ((j / (height - 1)) * 2 - 1) * g.planeDepth * 0.5
  const edgePoint = (i0, j0, i1, j1) => {
    const a = heights[j0 * width + i0] - level
    const b = heights[j1 * width + i1] - level
    const f = a / (a - b)
    return [sx(i0 + (i1 - i0) * f), sz(j0 + (j1 - j0) * f)]
  }
  for (let j = 0; j < height - 1; j++) {
    for (let i = 0; i < width - 1; i++) {
      const v0 = heights[j * width + i] > level // top-left
      const v1 = heights[j * width + i + 1] > level // top-right
      const v2 = heights[(j + 1) * width + i + 1] > level // bottom-right
      const v3 = heights[(j + 1) * width + i] > level // bottom-left
      const code = (v0 ? 8 : 0) | (v1 ? 4 : 0) | (v2 ? 2 : 0) | (v3 ? 1 : 0)
      if (code === 0 || code === 15) continue
      const top = () => edgePoint(i, j, i + 1, j)
      const right = () => edgePoint(i + 1, j, i + 1, j + 1)
      const bottom = () => edgePoint(i, j + 1, i + 1, j + 1)
      const left = () => edgePoint(i, j, i, j + 1)
      const pairs = {
        1: [[left, bottom]], 14: [[left, bottom]],
        2: [[bottom, right]], 13: [[bottom, right]],
        3: [[left, right]], 12: [[left, right]],
        4: [[top, right]], 11: [[top, right]],
        5: [[left, top], [bottom, right]],
        6: [[top, bottom]], 9: [[top, bottom]],
        7: [[left, top]], 8: [[left, top]],
        10: [[top, right], [left, bottom]]
      }[code]
      for (const [ea, eb] of pairs) {
        const [ax, az] = ea()
        const [bx, bz] = eb()
        out.push(ax, yWorld, az, bx, yWorld, bz)
      }
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(out, 3))
  return geo
}

function updateTideLines(t) {
  const n = g.tideLines.length
  g.tideLines.forEach((line, k) => {
    // phase lags toward the shore so each swell appears to roll in and break
    const wave = 0.5 + 0.5 * Math.sin(t * 0.9 - k * 1.1)
    const nearShore = (k + 1) / n
    line.material.opacity = (0.1 + 0.6 * wave * wave) * (0.5 + 0.5 * nearShore)
    line.position.y = Math.sin(t * 0.25) * 0.08 // slow tidal rise and fall
  })
}

function findTowerSites(count, existing) {
  const { heights, width, height } = g.gridData
  const cands = []
  for (let j = 4; j < height - 4; j += 3) {
    for (let i = 4; i < width - 4; i += 3) {
      const h = heights[j * width + i]
      if (h < 60) continue
      const xn = (i / (width - 1)) * 2 - 1
      const zn = (j / (height - 1)) * 2 - 1
      if (Math.abs(xn) > 0.78 || Math.abs(zn) > 0.78) continue
      cands.push({ xn, zn, h })
    }
  }
  cands.sort((a, b) => b.h - a.h)
  const taken = [...existing]
  const picked = []
  for (const c of cands) {
    if (picked.length >= count) break
    if (taken.every((t) => Math.hypot(t.xn - c.xn, t.zn - c.zn) > 0.42)) {
      picked.push(c)
      taken.push(c)
    }
  }
  return picked
}

// Fixed-wing UAVs, datalinks and a counter-UAV airspace monitor (detect + identify only)
function buildAirLayer(group) {
  const overwatch = buildFixedWingUAV(COLORS.ice)
  const owCone = buildSensorCone(COLORS.cyan, 0.06)
  group.add(overwatch.group, owCone)

  const scout = buildFixedWingUAV(COLORS.cyan)
  scout.group.scale.setScalar(0.85)
  const scCone = buildSensorCone(COLORS.cyan, 0.05)
  group.add(scout.group, scCone)

  const links = {
    owVessel: dashedLine(COLORS.cyan, 0.5),
    owTower: dashedLine(COLORS.steel, 0.45),
    scTower: dashedLine(COLORS.steel, 0.45)
  }
  Object.values(links).forEach((l) => group.add(l))

  // C-UAV sensor sits on the non-relay mast (or the first tower if none)
  const site = g.towers.find((t) => t.extra) || g.towers[0]
  const track = dashedLine(COLORS.amber, 0.6, 1.4, 1.2)
  track.visible = false
  group.add(track)
  const idRing = buildPulseRing(COLORS.amber, 0.7)
  idRing.visible = false
  group.add(idRing)

  // The overwatch UAV flies its own fixed loop over the strait, independent of the
  // vessel (centred on the patrol track's centroid, not on the moving boat)
  const owCenter = new THREE.Vector3()
  const patrolPts = g.patrolCurve.getPoints(48)
  patrolPts.forEach((p) => owCenter.add(p))
  owCenter.divideScalar(patrolPts.length).setY(0)

  g.air = {
    overwatch: { ...overwatch, cone: owCone, angle: 2.4, center: owCenter, pos: new THREE.Vector3() },
    scout: { ...scout, cone: scCone, angle: 1.2, pos: new THREE.Vector3() },
    links,
    cuav: { site, track, idRing, holdTime: 0 }
  }
}

function disposeTerrain() {
  if (g.terrain) {
    g.scene.remove(g.terrain)
    g.terrain.material.dispose()
  }
  if (g.grid) {
    g.scene.remove(g.grid)
    g.grid.material.dispose()
  }
  if (g.terrain) g.terrain.geometry.dispose()
  g.terrain = null
  g.grid = null
}

function buildArchipelago(seedValue) {
  disposeTerrain()
  const grid = generateArchipelagoGrid({ seed: seedValue, segments: 184 })
  g.gridData = grid

  const { heights, width: gw, height: gh, min, max, widthMeters, heightMeters } = grid
  const scale = TARGET_SIZE / Math.max(widthMeters, heightMeters)
  g.scale = scale
  g.planeWidth = widthMeters * scale
  g.planeDepth = heightMeters * scale

  const geo = new THREE.PlaneGeometry(g.planeWidth, g.planeDepth, gw - 1, gh - 1)
  const pos = geo.attributes.position
  const colors = new Float32Array(pos.count * 3)
  const col = new THREE.Color()

  for (let v = 0; v < pos.count; v++) {
    const hMeters = heights[v]
    pos.setZ(v, hMeters * scale)
    let t
    if (hMeters <= 0) {
      t = 0.215 * (1 - Math.min(1, Math.abs(hMeters) / Math.max(1, Math.abs(min))))
    } else {
      t = 0.215 + 0.785 * Math.min(1, hMeters / Math.max(1, max))
    }
    colorAt(t, col)
    colors[v * 3] = col.r
    colors[v * 3 + 1] = col.g
    colors[v * 3 + 2] = col.b
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geo.rotateX(-Math.PI / 2)
  geo.computeVertexNormals()

  // Shift Coastal abyssal marine ink silhouette (#03141f) catching #58dfff & #177eb8 rim light
  const fillMat = new THREE.MeshStandardMaterial({
    color: SCENE.silhouette,
    roughness: 0.56,
    metalness: 0.28,
    clippingPlanes: SEA_LEVEL_CLIP
  })
  const fill = new THREE.Mesh(geo, fillMat)
  fill.scale.y = EXAGGERATION
  g.scene.add(fill)
  g.terrain = fill

  // Glowing additive hypsometric wireframe grid in Shift Coastal blues & cyan
  const gridMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    wireframe: true,
    transparent: true,
    opacity: 0.44,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    clippingPlanes: SEA_LEVEL_CLIP
  })
  gridMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      '#include <project_vertex>',
      `#include <project_vertex>
      gl_Position = projectionMatrix * vec4( mvPosition.xyz * ${(1 - GRID_DEPTH_PULL).toFixed(4)}, 1.0 );`
    )
  }
  const gridMesh = new THREE.Mesh(geo, gridMat)
  gridMesh.scale.y = EXAGGERATION
  g.scene.add(gridMesh)
  g.grid = gridMesh

  if (g.water) g.water.position.y = 0
  buildTacticalOverlays()
}

// Recolour the scene for the active theme. Terrain, overlays and the vessel read the
// palette when they are built, so they are rebuilt; the rest is updated in place.
function applyScenePalette() {
  if (!g.scene) return
  g.bgTex?.dispose()
  g.bgTex = makeMaritimeBackdrop()
  g.scene.background = g.bgTex
  g.scene.fog?.color.setHex(SCENE.fog)

  if (g.horizonSprite) {
    g.horizonSprite.material.map?.dispose()
    g.horizonSprite.material.map = makeHorizonDiscTexture()
    g.horizonSprite.material.needsUpdate = true
  }

  if (g.stars) {
    g.scene.remove(g.stars)
    g.stars.geometry.dispose()
    g.stars.material.map?.dispose()
    g.stars.material.dispose()
  }
  g.stars = buildStarField(LOW_POWER ? 500 : 1100)
  g.scene.add(g.stars)

  const wu = g.water?.material.uniforms
  if (wu) {
    wu.waterColor.value.setHex(SCENE.waterColor)
    wu.sunColor.value.setHex(SCENE.waterSun)
  }
  g.keyLight?.color.setHex(SCENE.keyLight)
  g.rimLight?.color.setHex(SCENE.rimLight)
  g.ambientLight?.color.setHex(SCENE.ambient)

  if (g.gridData) buildArchipelago(DEFAULT_SEED)
}
let offThemeChange = null

function sampleCameraSpline(u) {
  const clamped = Math.min(1, Math.max(0, u))
  orbitPosAt(clamped, g.camGoalPos)
  camTargetSpline.getPoint(clamped, g.camGoalTarget)
}

// Device tier and motion preference, read once at init (motion also live-updates)
const LOW_POWER =
  typeof window !== 'undefined' &&
  (window.matchMedia('(max-width: 768px)').matches ||
    window.matchMedia('(pointer: coarse)').matches ||
    (navigator.hardwareConcurrency || 8) <= 4)
const reducedMotionQuery =
  typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null
let reducedMotion = !!reducedMotionQuery?.matches
function onMotionPrefChange(e) {
  reducedMotion = e.matches
}

function init() {
  const el = container.value
  if (!el) return
  const w = el.clientWidth || window.innerWidth
  const h = el.clientHeight || window.innerHeight

  let renderer
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
  } catch {
    return
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, LOW_POWER ? 1.25 : 1.75))
  renderer.setSize(w, h)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 0.95
  renderer.localClippingEnabled = true
  el.appendChild(renderer.domElement)
  g.renderer = renderer

  const scene = new THREE.Scene()
  g.bgTex = makeMaritimeBackdrop()
  scene.background = g.bgTex
  scene.fog = new THREE.FogExp2(SCENE.fog, 0.00042)
  g.scene = scene

  const camera = new THREE.PerspectiveCamera(52, w / h, 2, 60000)
  camera.position.copy(g.camCurrentPos)
  g.camera = camera

  const sunDir = new THREE.Vector3(0.22, 0.09, -1).normalize()

  const horizonMat = new THREE.SpriteMaterial({
    map: makeHorizonDiscTexture(),
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  })
  const horizonSprite = new THREE.Sprite(horizonMat)
  horizonSprite.scale.set(2200, 2200, 1)
  horizonSprite.position.copy(sunDir).multiplyScalar(7200)
  scene.add(horizonSprite)
  g.horizonSprite = horizonSprite

  g.stars = buildStarField(LOW_POWER ? 500 : 1100)
  scene.add(g.stars)

  // Reflective dark ocean water with Shift Cyan (#58dfff) highlights on abyssal ink (#020a12)
  const water = new Water(new THREE.PlaneGeometry(WATER_EXTENT, WATER_EXTENT), {
    textureWidth: LOW_POWER ? 256 : 512,
    textureHeight: LOW_POWER ? 256 : 512,
    waterNormals: generateWaterNormals(LOW_POWER ? 256 : 512),
    sunDirection: sunDir.clone(),
    sunColor: SCENE.waterSun,
    waterColor: SCENE.waterColor,
    distortionScale: BASE_DISTORTION * waveStrength.value,
    fog: true
  })
  water.rotation.x = -Math.PI / 2
  water.position.y = 0
  // De-correlate the shader's two main normal layers (stock scales 103 and 107
  // beat against each other into a regular moire); rotate and rescale the second.
  water.material.fragmentShader = water.material.fragmentShader.replace(
    'vec2 uv1 = uv / 107.0-vec2( time / -19.0, time / 31.0 );',
    'vec2 uv1 = mat2( 0.8, -0.6, 0.6, 0.8 ) * uv / 61.3 - vec2( time / -23.0, time / 37.0 );'
  )
  // Wave strength: scales how far the sampled normals tilt
  water.material.uniforms.waveStrength = { value: waveStrength.value }
  water.material.fragmentShader = water.material.fragmentShader
    .replace('uniform float time;', 'uniform float time;\n\t\t\t\tuniform float waveStrength;')
    .replace(
      'noise.xzy * vec3( 1.5, 1.0, 1.5 )',
      'noise.xzy * vec3( 1.5 * waveStrength, 1.0, 1.5 * waveStrength )'
    )
  // Keep the star dome out of the mirror pass so it never shows as dots in the ocean
  const waterBeforeRender = water.onBeforeRender
  water.onBeforeRender = function (...args) {
    const starsVisible = g.stars ? g.stars.visible : true
    if (g.stars) g.stars.visible = false
    waterBeforeRender.apply(this, args)
    if (g.stars) g.stars.visible = starsVisible
  }
  scene.add(water)
  g.water = water

  // Brand rim lighting: Shift Cyan primary + Maritime Blue counter-rim
  const cyanKey = new THREE.DirectionalLight(SCENE.keyLight, 2.05)
  g.keyLight = cyanKey
  cyanKey.position.set(-680, 440, -480)
  scene.add(cyanKey)

  const blueRim = new THREE.DirectionalLight(SCENE.rimLight, 2.1)
  g.rimLight = blueRim
  blueRim.position.set(760, 480, 400)
  scene.add(blueRim)

  g.ambientLight = new THREE.AmbientLight(SCENE.ambient, 0.9)
  scene.add(g.ambientLight)

  const composer = new EffectComposer(renderer)
  composer.addPass(new RenderPass(scene, camera))
  const bloom = new UnrealBloomPass(
    new THREE.Vector2(Math.floor(w * 0.65), Math.floor(h * 0.65)),
    BASE_BLOOM_STRENGTH * glowLevel.value,
    0.45,
    0.24
  )
  // Bloom is the most expensive pass; phones and low-core devices skip it
  if (!LOW_POWER) composer.addPass(bloom)
  composer.addPass(new OutputPass())
  g.composer = composer
  g.bloom = bloom
  offThemeChange = onThemeChange(applyScenePalette)

  buildArchipelago(DEFAULT_SEED)
  g.smoothScroll = Math.min(1, Math.max(0, props.scrollProgress))
  g.camProgress = g.smoothScroll
  sampleCameraSpline(g.camProgress)
  g.camCurrentPos.copy(g.camGoalPos)
  g.camCurrentTarget.copy(g.camGoalTarget)
  g.camLookDir.subVectors(g.camCurrentTarget, g.camCurrentPos).normalize()
  camera.position.copy(g.camCurrentPos)
  camera.lookAt(g.camCurrentTarget)

  g.last = performance.now()
  g.ro = new ResizeObserver(onResize)
  g.ro.observe(el)
  document.addEventListener('visibilitychange', onVisibilityChange)
  reducedMotionQuery?.addEventListener('change', onMotionPrefChange)

  animate()
}

function onVisibilityChange() {
  g.paused = document.hidden
  if (!g.paused) {
    g.last = performance.now()
  }
}

function onResize() {
  const el = container.value
  if (!el || !g.renderer) return
  const w = el.clientWidth || window.innerWidth
  const h = el.clientHeight || window.innerHeight
  g.renderer.setSize(w, h)
  g.composer.setSize(w, h)
  g.camera.aspect = w / h
  g.camera.updateProjectionMatrix()
}

const tmpPos = new THREE.Vector3()
const tmpAhead = new THREE.Vector3()
const tmpMid = new THREE.Vector3()
const tmpA = new THREE.Vector3()
const tmpB = new THREE.Vector3()

const CUAV_RANGE = 85
const SECTION_COUNT = 6

function smooth01(x) {
  const t = Math.min(1, Math.max(0, x))
  return t * t * (3 - 2 * t)
}

// Scroll-driven layer weight: fades in approaching section k, peaks there,
// then settles to a quiet floor so later sections stay uncluttered.
function layerWeight(k, floor = 0.3) {
  const s = g.smoothScroll * (SECTION_COUNT - 1)
  const rise = smooth01((s - (k - 0.75)) / 0.75)
  const settle = 1 - (1 - floor) * smooth01((s - k - 0.2) / 0.9)
  return rise * settle
}

// Apply a weight to everything under obj, relative to each material's built-in opacity.
function fade(obj, w) {
  obj.visible = w > 0.01
  if (!obj.visible) return
  obj.traverse((o) => {
    const m = o.material
    if (!m) return
    if (m.userData.base === undefined) m.userData.base = m.opacity
    m.opacity = m.userData.base * w
  })
}

function linkColor(base) {
  if (props.linkMode === 'contested') return COLORS.amber
  if (props.linkMode === 'resync') return COLORS.ice
  return base
}

function nearestTower(p) {
  let best = null
  let bestD = Infinity
  for (const t of g.towers) {
    const d = t.top.distanceTo(p)
    if (d < bestD) {
      bestD = d
      best = t
    }
  }
  return { tower: best, dist: bestD }
}

function updateTowers(t, wRadio) {
  for (const tower of g.towers) {
    tower.beacon.material.opacity = Math.sin(t * 2.4 + tower.phase * 9) > 0.6 ? 0.9 : 0.1
    tower.pulses.forEach((ring, k) => {
      const f = (t * 0.32 + tower.phase + k * 0.5) % 1
      const r = 4 + f * 44
      ring.visible = wRadio > 0.01
      ring.scale.set(r, 1, r)
      ring.material.color.setHex(linkColor(COLORS.cyan))
      ring.material.opacity = 0.3 * (1 - f) * wRadio
    })
  }
  const contested = props.linkMode === 'contested'
  for (const line of g.backhaul) {
    line.visible = wRadio > 0.01
    line.material.color.setHex(linkColor(COLORS.steel))
    const base = contested ? 0.1 + 0.08 * Math.sin(t * 9) : props.linkMode === 'resync' ? 0.5 : 0.24
    line.material.opacity = base * wRadio
  }
}

const UAV_CLEARANCE = 14 // world units above terrain or any mast top within reach

// Highest obstacle (terrain or mast top) near a world x/z, in world units
function obstacleHeight(x, z) {
  const xn = x / (g.planeWidth * 0.5)
  const zn = z / (g.planeDepth * 0.5)
  let top = 0
  for (const [dx, dz] of [[0, 0], [0.03, 0], [-0.03, 0], [0, 0.03], [0, -0.03]]) {
    const hm = sampleHeightAtNorm(xn + dx, zn + dz)
    top = Math.max(top, hm * g.scale * EXAGGERATION)
  }
  for (const tw of g.towers) {
    if (Math.hypot(tw.top.x - x, tw.top.z - z) < 18) top = Math.max(top, tw.top.y)
  }
  return top
}

function flyOrbit(uav, center, rx, rz, cruiseAlt, speed, delta) {
  uav.angle += delta * speed
  const a = uav.angle
  const x = center.x + Math.cos(a) * rx
  const z = center.z + Math.sin(a) * rz
  // Climb early over high ground (look ahead along the orbit), descend gently afterwards
  const ahead = a + 0.25 * Math.sign(speed)
  const need = Math.max(
    obstacleHeight(x, z),
    obstacleHeight(center.x + Math.cos(ahead) * rx, center.z + Math.sin(ahead) * rz)
  )
  const goalAlt = Math.max(cruiseAlt, need + UAV_CLEARANCE)
  if (uav.alt === undefined) uav.alt = goalAlt
  const rate = goalAlt > uav.alt ? 3.5 : 0.8
  uav.alt += (goalAlt - uav.alt) * Math.min(1, delta * rate)
  uav.alt = Math.max(uav.alt, need + UAV_CLEARANCE * 0.6)
  const alt = uav.alt
  uav.pos.set(x, alt, z)
  uav.group.position.copy(uav.pos)
  tmpA.set(-Math.sin(a) * rx, 0, Math.cos(a) * rz).normalize().add(uav.pos)
  uav.group.lookAt(tmpA)
  uav.group.rotateZ(0.32) // bank into the turn
  uav.cone.position.copy(uav.pos)
  uav.cone.scale.set(alt * 0.3, alt, alt * 0.3)
}

function updateAirLayer(delta, vesselPos) {
  const air = g.air
  if (!air) return
  const t = g.clockTime
  const finale = 1 - 0.5 * smooth01(g.smoothScroll * (SECTION_COUNT - 1) - 4.2)

  // 0 Hero: vessel only. 1 Thesis: radio towers transmit. 2 Perception: overwatch UAV.
  // 3 Edge/Cloud: datalinks. 4 Missions: scout UAV + C-UAV airspace monitor.
  const wRadio = layerWeight(1, 0.35) * finale
  const wOverwatch = layerWeight(2, 0.6) * finale
  const wLinks = layerWeight(3, 0.25) * finale
  const wCuav = layerWeight(4, 0.4) * finale

  flyOrbit(air.overwatch, air.overwatch.center, 105, 72, 46, 0.24, delta)
  fade(air.overwatch.group, wOverwatch)
  fade(air.overwatch.cone, wOverwatch)
  air.overwatch.strobe.material.opacity = (t * 1.1) % 1 < 0.1 ? wOverwatch : 0.05 * wOverwatch

  flyOrbit(air.scout, tmpB.set(0, 0, 0), 150, 115, 58, 0.16, delta)
  fade(air.scout.group, wCuav)
  fade(air.scout.cone, wCuav)
  air.scout.strobe.material.opacity = (t * 1.1 + 0.5) % 1 < 0.1 ? wCuav : 0.05 * wCuav

  // Datalinks
  setSegment(air.links.owVessel, air.overwatch.pos, tmpB.copy(vesselPos).setY(1.6))
  const owNear = nearestTower(air.overwatch.pos).tower
  if (owNear) setSegment(air.links.owTower, air.overwatch.pos, owNear.top)
  const scNear = nearestTower(air.scout.pos).tower
  if (scNear) setSegment(air.links.scTower, air.scout.pos, scNear.top)
  const contested = props.linkMode === 'contested'
  const linkOp = contested
    ? 0.2 + 0.2 * Math.max(0, Math.sin(t * 11))
    : props.linkMode === 'resync'
      ? 0.8
      : 0.45
  const linkW = {
    owVessel: Math.min(wLinks, wOverwatch),
    owTower: Math.min(wLinks, wOverwatch),
    scTower: Math.min(wLinks, wCuav)
  }
  for (const [key, base] of [
    ['owVessel', COLORS.cyan],
    ['owTower', COLORS.steel],
    ['scTower', COLORS.steel]
  ]) {
    const l = air.links[key]
    l.visible = linkW[key] > 0.01
    l.material.color.setHex(linkColor(base))
    l.material.opacity = linkOp * linkW[key]
  }

  // C-UAV monitor: detects aircraft entering its range, tracks, then confirms friendly ID
  const c = air.cuav
  const inside = air.scout.pos.distanceTo(c.site.top) < CUAV_RANGE
  c.holdTime = inside ? c.holdTime + delta : 0
  const identified = c.holdTime > 1.6
  const trackW = inside ? wCuav : 0
  c.track.visible = trackW > 0.01
  c.idRing.visible = trackW > 0.01
  if (c.track.visible) {
    const col = identified ? COLORS.green : COLORS.amber
    setSegment(c.track, c.site.top, air.scout.pos)
    c.track.material.color.setHex(col)
    c.track.material.opacity = 0.55 * trackW
    const f = (t * 0.9) % 1
    c.idRing.position.copy(air.scout.pos)
    c.idRing.scale.set(3 + f * 6, 1, 3 + f * 6)
    c.idRing.material.color.setHex(col)
    c.idRing.material.opacity = 0.6 * (1 - f) * trackW
  }

  updateTowers(t, wRadio)
}

function updateTacticalOverlays(delta) {
  if (!g.overlayGroup || !g.patrolCurve) return

  g.clockTime += delta
  const t = (g.clockTime * 0.018) % 1
  const tAhead = (t + 0.008) % 1

  g.patrolCurve.getPointAt(t, tmpPos)
  g.patrolCurve.getPointAt(tAhead, tmpAhead)

  g.vesselGroup.position.copy(tmpPos)
  g.vesselGroup.lookAt(tmpAhead.x, tmpPos.y, tmpAhead.z)
  g.radarSweep.rotation.y -= delta * 2.2
  updateAirLayer(delta, tmpPos)
  updateTideLines(g.clockTime)

  g.wakePoints.pop()
  g.wakePoints.unshift(tmpPos.clone().setY(0.22))
  g.wakeLine.geometry.setFromPoints(g.wakePoints)

  if (g.hazardPing) {
    const pulse = 0.85 + 0.32 * Math.sin(g.clockTime * 3.4)
    g.hazardPing.scale.set(pulse, pulse, 1)
  }

  if (g.aisContact) {
    const m = g.gridData.markers
    const laneT = (g.clockTime * 0.025) % 1
    const ax = m.aisLaneStart.xn + (m.aisLaneEnd.xn - m.aisLaneStart.xn) * laneT
    const az = m.aisLaneStart.zn + (m.aisLaneEnd.zn - m.aisLaneStart.zn) * laneT
    g.aisContact.position.copy(normToWorld(ax, az, 0.5))
    g.aisContact.rotation.y = g.clockTime * 0.6
  }

  if (g.darkContact && g.opticalCueLine) {
    const dc = g.gridData.markers.darkContactLoop
    const ang = g.clockTime * 0.35
    const dx = dc.xn + Math.cos(ang) * dc.rx
    const dz = dc.zn + Math.sin(ang) * dc.rz
    const dWorld = normToWorld(dx, dz, 0.55)
    g.darkContact.position.copy(dWorld)
    g.darkContact.scale.setScalar(0.92 + 0.16 * Math.sin(g.clockTime * 5.0))

    const dist = tmpPos.distanceTo(dWorld)
    const cued = dist < 175
    g.opticalCueLine.visible = cued
    if (cued) {
      g.opticalCueLine.geometry.setFromPoints([
        tmpPos.clone().setY(1.2),
        dWorld.clone().setY(0.8)
      ])
    }
  }

  const isContested = props.linkMode === 'contested'
  const isResync = props.linkMode === 'resync'
  for (let idx = 0; idx < g.syncArcs.length; idx++) {
    const { line, anchor } = g.syncArcs[idx]
    line.visible = !isContested || idx === 0
    const mat = line.material
    if (isContested) {
      mat.color.setHex(COLORS.amber)
      mat.opacity = 0.14 + 0.08 * Math.sin(g.clockTime * 7.0)
    } else if (isResync) {
      mat.color.setHex(COLORS.ice)
      mat.opacity = 0.6 + 0.2 * Math.sin(g.clockTime * 6.0)
    } else {
      mat.color.setHex(COLORS.steel)
      mat.opacity = 0.34 * Math.max(0.35, layerWeight(3, 0.35))
    }

    const arcPositions = line.geometry.attributes.position
    const count = arcPositions.count
    for (let i = 0; i < count; i++) {
      const u = i / (count - 1)
      tmpMid.lerpVectors(tmpPos, anchor, u)
      tmpMid.y += Math.sin(u * Math.PI) * 28
      arcPositions.setXYZ(i, tmpMid.x, tmpMid.y, tmpMid.z)
    }
    arcPositions.needsUpdate = true
  }

  g.telemetryTimer += delta
  if (g.telemetryTimer > 0.25) {
    g.telemetryTimer = 0
    const headingRad = Math.atan2(tmpAhead.x - tmpPos.x, -(tmpAhead.z - tmpPos.z))
    const headingDeg = Math.round(((headingRad * 180) / Math.PI + 360) % 360)
    const keelDepth = Math.abs(
      Math.min(
        -3,
        Math.round(
          sampleHeightAtNorm(tmpPos.x / (g.planeWidth * 0.5), tmpPos.z / (g.planeDepth * 0.5))
        )
      )
    )
    emit('telemetry', {
      heading: String(headingDeg).padStart(3, '0'),
      speedKnots: (18.4 + Math.sin(g.clockTime * 0.7) * 1.3).toFixed(1),
      depthMeters: keelDepth
    })
  }
}

function animate() {
  g.raf = requestAnimationFrame(animate)
  if (g.paused) return

  const now = performance.now()
  const delta = Math.min(0.05, (now - g.last) / 1000)
  g.last = now

  // Reduced motion: ambient animation (vessel, UAVs, water, tides) slows to a crawl
  const ambientDelta = reducedMotion ? delta * 0.1 : delta

  if (g.water) {
    g.water.material.uniforms['time'].value += ambientDelta * 0.75
  }

  updateTacticalOverlays(ambientDelta)

  // Stage 1: Critically-damped spring on scroll progress
  const omega = 3.2
  const targetScroll = Math.min(1, Math.max(0, props.scrollProgress))
  const accel = (targetScroll - g.smoothScroll) * (omega * omega) - 2 * omega * g.scrollVelocity
  g.scrollVelocity += accel * delta
  g.scrollVelocity = Math.max(-0.55, Math.min(0.55, g.scrollVelocity))
  g.smoothScroll = Math.min(1, Math.max(0, g.smoothScroll + g.scrollVelocity * delta))

  // Camera trails the scroll along its path at a capped speed (stays on the orbit,
  // so the one-way rotation holds even when it is catching up)
  advanceCamProgress(g.smoothScroll, delta)
  sampleCameraSpline(g.camProgress)

  // Stage 2: Gentle exponential camera settle + subtle ambient breathe
  const damp = 1 - Math.exp(-delta * 2.1)
  const swayAmt = reducedMotion ? 0 : 1
  const swayX = Math.sin(g.clockTime * 0.13) * 3.0 * swayAmt
  const swayZ = Math.sin(g.clockTime * 0.09) * 2.6 * swayAmt

  camPrevPos.copy(g.camCurrentPos)
  g.camCurrentPos.x += (g.camGoalPos.x + swayX - g.camCurrentPos.x) * damp
  g.camCurrentPos.y += (g.camGoalPos.y - g.camCurrentPos.y) * damp
  g.camCurrentPos.z += (g.camGoalPos.z + swayZ - g.camCurrentPos.z) * damp
  g.camCurrentTarget.lerp(g.camGoalTarget, damp)

  // Hard cap: no frame moves the camera faster than MAX_CAM_SPEED
  camStep.subVectors(g.camCurrentPos, camPrevPos)
  const maxStep = MAX_CAM_SPEED * delta
  if (camStep.length() > maxStep) {
    g.camCurrentPos.copy(camPrevPos).add(camStep.setLength(maxStep))
  }

  // Hard cap on view rotation: turn toward the target no faster than MAX_CAM_TURN
  camWantDir.subVectors(g.camCurrentTarget, g.camCurrentPos).normalize()
  const turnAngle = g.camLookDir.angleTo(camWantDir)
  if (turnAngle > 1e-6) {
    camTurn.setFromUnitVectors(g.camLookDir, camWantDir)
    const maxTurn = MAX_CAM_TURN * delta
    if (turnAngle > maxTurn) camTurn.slerp(camNoTurn, 1 - maxTurn / turnAngle)
    g.camLookDir.applyQuaternion(camTurn).normalize()
  }

  g.camera.position.copy(g.camCurrentPos)
  g.camera.lookAt(camWantDir.copy(g.camCurrentPos).add(g.camLookDir))
  g.stars?.position.copy(g.camCurrentPos)

  g.composer.render()
}

onMounted(init)

onBeforeUnmount(() => {
  cancelAnimationFrame(g.raf)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  reducedMotionQuery?.removeEventListener('change', onMotionPrefChange)
  offThemeChange?.()
  g.ro?.disconnect()
  disposeOverlays()
  disposeTerrain()
  g.water?.geometry.dispose()
  g.water?.material.dispose()
  g.horizonSprite?.material.map?.dispose()
  g.horizonSprite?.material.dispose()
  g.bgTex?.dispose()
  g.stars?.geometry.dispose()
  g.stars?.material.map?.dispose()
  g.stars?.material.dispose()
  g.composer?.dispose?.()
  g.renderer?.dispose()
  if (g.renderer?.domElement?.parentNode) {
    g.renderer.domElement.parentNode.removeChild(g.renderer.domElement)
  }
})
</script>

<style scoped>
.coastal-scene {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 0;
  pointer-events: none;
}

.scene-controls {
  position: fixed;
  left: 16px;
  bottom: 16px;
  z-index: 60;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  pointer-events: none;
}

.scene-controls__panel,
.scene-controls__toggle {
  pointer-events: auto;
  border: 1px solid rgba(var(--rgb-cyan), 0.35);
  background: rgba(var(--rgb-panel), 0.72);
  backdrop-filter: blur(6px);
  color: var(--shift-cyan, #58dfff);
}

.scene-controls__panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 6px;
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.scene-controls__row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.scene-controls__label {
  min-width: 3.6em;
}

.scene-controls__select {
  width: 160px;
  padding: 4px 6px;
  border: 1px solid rgba(var(--rgb-cyan), 0.35);
  border-radius: 4px;
  background: rgba(var(--rgb-bg), 0.85);
  color: inherit;
  font: inherit;
  letter-spacing: inherit;
  text-transform: inherit;
  cursor: pointer;
}

.scene-controls__select:focus-visible {
  outline: 1px solid var(--shift-cyan, #58dfff);
  outline-offset: 1px;
}

.scene-controls__row input {
  width: 160px;
  accent-color: var(--shift-cyan, #58dfff);
}

.scene-controls__value {
  min-width: 3.2em;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.scene-controls__toggle {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border-radius: 6px;
  cursor: pointer;
  opacity: 0.75;
  transition: opacity 0.15s ease, border-color 0.15s ease;
}

.scene-controls__toggle:hover,
.scene-controls__toggle:focus-visible,
.scene-controls__toggle[aria-expanded='true'] {
  opacity: 1;
  border-color: rgba(var(--rgb-cyan), 0.8);
}

.coastal-scene :deep(canvas) {
  display: block;
  width: 100% !important;
  height: 100% !important;
}
</style>

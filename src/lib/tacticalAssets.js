import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import oceanSledUrl from '../models/OceanSled.glb?url'
import { COLORS, SCENE } from './themes.js'

// Geometry/material builders for the coastal scene's air and comms layer:
// radio towers, fixed-wing UAVs and the counter-UAV airspace monitor.
// All builders return plain three.js objects; animation lives in CoastalScene.vue.

// Colours come from the active theme (see themes.js); both objects are mutated in place
// when the theme changes, so builders always read the current palette.
export { COLORS }

export function additiveBasic(color, opacity, extra = {}) {
  return new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    ...extra
  })
}

export function additiveLine(color, opacity) {
  return new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  })
}

export function dashedLine(color, opacity, dashSize = 2.2, gapSize = 1.6) {
  const mat = new THREE.LineDashedMaterial({
    color,
    transparent: true,
    opacity,
    dashSize,
    gapSize,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  })
  const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()])
  const line = new THREE.Line(geo, mat)
  line.frustumCulled = false
  return line
}

/** Move a 2-point line's ends and refresh dash distances. */
export function setSegment(line, a, b) {
  const p = line.geometry.attributes.position
  p.setXYZ(0, a.x, a.y, a.z)
  p.setXYZ(1, b.x, b.y, b.z)
  p.needsUpdate = true
  if (line.material.isLineDashedMaterial) line.computeLineDistances()
}

/**
 * Three-legged lattice radio mast with cross bracing, a top whip antenna,
 * an obstruction beacon and two side-mounted panel antennas.
 * Origin is the tower base; returns { group, top, beacon }.
 */
export function buildRadioTower(height = 16) {
  const group = new THREE.Group()
  const legs = 3
  const levels = 7
  const baseR = height * 0.16
  const topR = height * 0.035
  const ring = (k) => {
    const f = k / levels
    const r = baseR + (topR - baseR) * f
    const y = height * f
    return Array.from({ length: legs }, (_, i) => {
      const a = (i / legs) * Math.PI * 2
      return new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r)
    })
  }
  const seg = []
  for (let k = 0; k < levels; k++) {
    const lo = ring(k)
    const hi = ring(k + 1)
    for (let i = 0; i < legs; i++) {
      const j = (i + 1) % legs
      seg.push(lo[i], hi[i]) // leg
      seg.push(lo[i], lo[j]) // horizontal
      seg.push(lo[i], hi[j]) // diagonal brace
    }
  }
  const topRing = ring(levels)
  for (let i = 0; i < legs; i++) seg.push(topRing[i], topRing[(i + 1) % legs])
  const whipTop = new THREE.Vector3(0, height * 1.32, 0)
  seg.push(new THREE.Vector3(0, height, 0), whipTop)

  const lattice = new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints(seg),
    additiveLine(COLORS.steel, 0.78)
  )
  group.add(lattice)

  // Panel antennas at ~70% height
  const panelGeo = new THREE.PlaneGeometry(height * 0.06, height * 0.16)
  const panelMat = additiveBasic(COLORS.cyan, 0.55)
  for (let i = 0; i < legs; i++) {
    const a = (i / legs) * Math.PI * 2 + Math.PI / legs
    const r = baseR + (topR - baseR) * 0.72 + 0.35
    const panel = new THREE.Mesh(panelGeo, panelMat)
    panel.position.set(Math.cos(a) * r, height * 0.72, Math.sin(a) * r)
    panel.lookAt(panel.position.x * 2, panel.position.y, panel.position.z * 2)
    group.add(panel)
  }

  const beacon = new THREE.Mesh(
    new THREE.SphereGeometry(0.55, 10, 8),
    new THREE.MeshBasicMaterial({ color: COLORS.coral, transparent: true, opacity: 1 })
  )
  beacon.position.copy(whipTop)
  group.add(beacon)

  return { group, top: whipTop.clone(), beacon }
}

/** Horizontal unit ring used for radio emissions and ID pulses. */
export function buildPulseRing(color, opacity = 0.5) {
  const geo = new THREE.RingGeometry(0.92, 1, 64)
  geo.rotateX(-Math.PI / 2)
  return new THREE.Mesh(geo, additiveBasic(color, opacity))
}

/** Friendly fixed-wing overwatch UAV. Nose points +Z so lookAt() flies it forward. */
export function buildFixedWingUAV(color = COLORS.ice) {
  const group = new THREE.Group()
  const v = new Float32Array([
    // main wing
    -4.6, 0, 0.5, 4.6, 0, 0.5, 4.6, 0, -0.5,
    -4.6, 0, 0.5, 4.6, 0, -0.5, -4.6, 0, -0.5,
    // fuselage
    0, 0, 3.2, -0.45, 0, -2.8, 0.45, 0, -2.8,
    // tailplane
    -1.6, 0, -2.4, 1.6, 0, -2.4, 0, 0, -1.6,
    // fin
    0, 0, -1.8, 0, 1.1, -2.8, 0, 0, -2.8
  ])
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(v, 3))
  group.add(
    new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: 0.95 })
    )
  )
  const strobe = new THREE.Mesh(
    new THREE.SphereGeometry(0.32, 8, 6),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 1 })
  )
  strobe.position.set(0, 0.2, -2.6)
  group.add(strobe)
  return { group, strobe }
}

/** Downward EO/IR sensor cone, apex at origin, unit height. Scale y by altitude. */
export function buildSensorCone(color, opacity = 0.08) {
  const geo = new THREE.ConeGeometry(1, 1, 28, 1, true)
  geo.translate(0, -0.5, 0) // apex at origin, base at y = -1
  const mesh = new THREE.Mesh(geo, additiveBasic(color, opacity))
  return mesh
}

/** Soft round dot so stars (and their low-res water reflection) never read as squares. */
function makeStarSprite() {
  const s = 64
  const c = document.createElement('canvas')
  c.width = c.height = s
  const ctx = c.getContext('2d')
  const grad = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2)
  grad.addColorStop(0.0, 'rgba(255,255,255,1)')
  grad.addColorStop(0.25, 'rgba(255,255,255,0.85)')
  grad.addColorStop(0.6, 'rgba(255,255,255,0.18)')
  grad.addColorStop(1.0, 'rgba(255,255,255,0)')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, s, s)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

/**
 * Star dome on the upper hemisphere, unaffected by fog. Re-centre it on the
 * camera each frame so the camera never travels toward it.
 */
export function buildStarField(count = 1100, radius = 22000) {
  const pos = new Float32Array(count * 3)
  const col = new Float32Array(count * 3)
  let seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
  const tint = new THREE.Color(SCENE.stars)
  for (let i = 0; i < count; i++) {
    const az = rnd() * Math.PI * 2
    const el = Math.asin(0.04 + rnd() * 0.96)
    pos[i * 3] = Math.cos(el) * Math.cos(az) * radius
    pos[i * 3 + 1] = Math.sin(el) * radius
    pos[i * 3 + 2] = Math.cos(el) * Math.sin(az) * radius
    // Mostly dim stars with a few bright ones
    const b = 0.35 + Math.pow(rnd(), 3) * 0.65
    col[i * 3] = tint.r * b
    col[i * 3 + 1] = tint.g * b
    col[i * 3 + 2] = tint.b * b
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
  const points = new THREE.Points(
    geo,
    new THREE.PointsMaterial({
      map: makeStarSprite(),
      vertexColors: true,
      size: 4.5,
      sizeAttenuation: false,
      transparent: true,
      opacity: 1,
      fog: false,
      depthWrite: false,
      toneMapped: false
    })
  )
  points.frustumCulled = false
  points.renderOrder = -1
  return points
}

/**
 * Stylised uncrewed surface vessel: extruded hull with a fine bow and flat
 * transom, wheelhouse, sensor mast with radome, nav lights and a bow wave.
 * Bow points +Z so lookAt() drives it along its track. Origin at the waterline.
 */
export function buildVesselModel() {
  const group = new THREE.Group()
  const edgeMat = additiveLine(COLORS.cyan, 0.9)
  const solid = (color, emissive) =>
    new THREE.MeshStandardMaterial({
      color,
      emissive,
      emissiveIntensity: 0.9,
      roughness: 0.45,
      metalness: 0.4,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1
    })
  const withEdges = (geo, mat) => {
    const mesh = new THREE.Mesh(geo, mat)
    mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 25), edgeMat))
    return mesh
  }

  // Hull plan view (x = beam, y = length); bow at +y
  const plan = new THREE.Shape()
  plan.moveTo(-1.25, -4.2)
  plan.lineTo(1.25, -4.2)
  plan.lineTo(1.45, -1.2)
  plan.quadraticCurveTo(1.5, 2.6, 0, 5.4)
  plan.quadraticCurveTo(-1.5, 2.6, -1.45, -1.2)
  plan.closePath()
  const hullGeo = new THREE.ExtrudeGeometry(plan, {
    depth: 0.85,
    bevelEnabled: true,
    bevelThickness: 0.12,
    bevelSize: 0.1,
    bevelSegments: 1,
    curveSegments: 10
  })
  hullGeo.rotateX(Math.PI / 2) // length -> +Z, extrusion -> down
  hullGeo.translate(0, 0.95, 0)
  // Narrow the bottom towards a keel and rake the stem back below the deck
  const hp = hullGeo.attributes.position
  for (let i = 0; i < hp.count; i++) {
    const depth = 1 - Math.min(1, Math.max(0, hp.getY(i) / 0.95)) // 0 at deck, 1 at keel
    hp.setX(i, hp.getX(i) * (1 - 0.55 * depth))
    const z = hp.getZ(i)
    if (z > 0) hp.setZ(i, z * (1 - 0.22 * depth))
  }
  hullGeo.computeVertexNormals()
  group.add(withEdges(hullGeo, solid(...SCENE.hullBody)))

  // Deck stripe down the centreline
  const stripe = new THREE.Mesh(
    new THREE.PlaneGeometry(0.16, 6.4).rotateX(-Math.PI / 2).translate(0, 1.09, 0.6),
    additiveBasic(COLORS.cyan, 0.5)
  )
  group.add(stripe)

  // Wheelhouse, tapered towards the top
  const cabinGeo = new THREE.BoxGeometry(1.7, 0.85, 2.3)
  const cp = cabinGeo.attributes.position
  for (let i = 0; i < cp.count; i++) {
    if (cp.getY(i) > 0) {
      cp.setX(i, cp.getX(i) * 0.78)
      cp.setZ(i, cp.getZ(i) * 0.8 - 0.15)
    }
  }
  cabinGeo.computeVertexNormals()
  cabinGeo.translate(0, 1.5, -1.0)
  group.add(withEdges(cabinGeo, solid(...SCENE.hullCabin)))

  // Window band across the front of the wheelhouse
  const glass = new THREE.Mesh(
    new THREE.PlaneGeometry(1.15, 0.2),
    additiveBasic(COLORS.ice, 0.8)
  )
  glass.position.set(0, 1.68, -0.02)
  glass.rotation.x = -0.35
  group.add(glass)

  // Sensor mast, yard and radome
  const mastPts = [
    new THREE.Vector3(0, 1.9, -1.3),
    new THREE.Vector3(0, 3.7, -1.5),
    new THREE.Vector3(-0.75, 3.15, -1.42),
    new THREE.Vector3(0.75, 3.15, -1.42)
  ]
  group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(mastPts), edgeMat))
  const radome = new THREE.Mesh(
    new THREE.SphereGeometry(0.22, 14, 10),
    additiveBasic(COLORS.cyan, 0.7)
  )
  radome.position.set(0, 3.78, -1.5)
  group.add(radome)

  // Navigation lights: port red (+X when facing +Z), starboard green, stern white
  const light = (color, x, y, z) => {
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(0.1, 8, 6),
      new THREE.MeshBasicMaterial({ color })
    )
    m.position.set(x, y, z)
    group.add(m)
  }
  light(SCENE.navPort, 1.0, 1.95, -0.6)
  light(COLORS.green, -1.0, 1.95, -0.6)
  light(SCENE.navMast, 0, 1.2, -4.15)

  // Bow wave: two short diverging lines off the stem
  const bowWave = new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0.12, 5.3),
      new THREE.Vector3(2.6, 0.12, 0.6),
      new THREE.Vector3(0, 0.12, 5.3),
      new THREE.Vector3(-2.6, 0.12, 0.6)
    ]),
    additiveLine(COLORS.ice, 0.45)
  )
  group.add(bowWave)

  return group
}

let oceanSledTemplate = null
let oceanSledPromise = null

export function hasOceanSledTemplate() {
  return oceanSledTemplate !== null
}

/** Load and cache the low-poly OceanSled GLB scene graph once. */
export function loadOceanSledTemplate() {
  if (oceanSledTemplate) return Promise.resolve(oceanSledTemplate)
  if (!oceanSledPromise) {
    const loader = new GLTFLoader()
    oceanSledPromise = new Promise((resolve, reject) => {
      loader.load(
        oceanSledUrl,
        (gltf) => {
          oceanSledTemplate = gltf.scene
          resolve(oceanSledTemplate)
        },
        undefined,
        (err) => {
          oceanSledPromise = null
          reject(err)
        }
      )
    })
  }
  return oceanSledPromise
}

/**
 * Low-poly OceanSled catamaran USV loaded from OceanSled.glb and styled in the
 * active tactical theme palette with edge highlights, nav lights and twin bow wakes.
 * Bow points +Z so lookAt() drives it along its track; origin sits at the waterline.
 */
export function buildOceanSledModel(template = oceanSledTemplate) {
  const group = new THREE.Group()
  if (!template) return group

  const solid = (color, emissive, emissiveIntensity = 0.9, roughness = 0.45, metalness = 0.4) =>
    new THREE.MeshStandardMaterial({
      color,
      emissive,
      emissiveIntensity,
      roughness,
      metalness,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1
    })

  const aluColor = new THREE.Color(SCENE.hullCabin[0]).lerp(new THREE.Color(COLORS.steel), 0.18)
  const aluEmissive = new THREE.Color(SCENE.hullCabin[1]).lerp(new THREE.Color(COLORS.cyan), 0.12)
  const equipColor = new THREE.Color(SCENE.hullCabin[0]).lerp(new THREE.Color(COLORS.ice), 0.25)

  const mats = {
    Aluminum_Light: solid(aluColor, aluEmissive, 0.95, 0.38, 0.45),
    Pontoon_Grey: solid(SCENE.hullBody[0], SCENE.hullBody[1], 0.72, 0.58, 0.24),
    Equipment_Grey: solid(equipColor, SCENE.hullCabin[1], 0.9, 0.4, 0.38),
    Sensor_BlueGrey: solid(COLORS.ice, COLORS.cyan, 0.55, 0.28, 0.3),
    Trim_Charcoal: solid(SCENE.silhouette, SCENE.hullBody[1], 0.4, 0.55, 0.25)
  }

  const edgeCyan = additiveLine(COLORS.cyan, 0.88)
  const edgeIce = additiveLine(COLORS.ice, 0.72)
  const edgeSteel = additiveLine(COLORS.steel, 0.42)
  const edgeDim = additiveLine(COLORS.steel, 0.3)

  const edgeConfig = {
    Aluminum_Light: [60, edgeCyan],
    Pontoon_Grey: [28, edgeSteel],
    Equipment_Grey: [55, edgeIce],
    Sensor_BlueGrey: [55, edgeCyan],
    Trim_Charcoal: [65, edgeDim]
  }

  const model = template.clone(true)
  const meshes = []
  model.traverse((obj) => {
    if (obj.isMesh) meshes.push(obj)
  })
  for (const mesh of meshes) {
    const matName = mesh.material?.name || 'Aluminum_Light'
    // Clone geometry so CoastalScene's disposeOverlays() never disposes the cached template
    const geo = mesh.geometry.clone()
    mesh.geometry = geo
    mesh.material = mats[matName] || mats.Aluminum_Light
    const [angle, lineMat] = edgeConfig[matName] || edgeConfig.Aluminum_Light
    mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, angle), lineMat))
  }

  // GLB bow points -X, port is +Z, up is +Y; +90 deg around Y maps bow -> +Z, port -> +X
  const S = 2.4
  const yWaterline = 0.26
  model.rotation.y = Math.PI / 2
  model.scale.setScalar(S)
  model.position.y = yWaterline * S
  group.add(model)

  // Navigation lights aligned to the OceanSled arch mounts: port red (+X), starboard green (-X), stern white
  const light = (color, x, y, z) => {
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(0.09, 8, 6),
      new THREE.MeshBasicMaterial({ color })
    )
    m.position.set(x, y, z)
    group.add(m)
  }
  light(SCENE.navPort, 0.544 * S, (1.244 + yWaterline) * S, -0.993 * S)
  light(COLORS.green, -0.544 * S, (1.244 + yWaterline) * S, -0.993 * S)
  light(SCENE.navMast, 0, (1.28 + yWaterline) * S, -1.24 * S)

  // Twin catamaran bow waves peeling off both pontoon nose cones
  const bowZ = 2.01 * S
  const tubeX = 0.72 * S
  const bowWave = new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(tubeX, 0.06, bowZ),
      new THREE.Vector3(1.68 * S, 0.06, 0.1 * S),
      new THREE.Vector3(tubeX, 0.06, bowZ),
      new THREE.Vector3(0.32 * S, 0.06, 0.55 * S),
      new THREE.Vector3(-tubeX, 0.06, bowZ),
      new THREE.Vector3(-1.68 * S, 0.06, 0.1 * S),
      new THREE.Vector3(-tubeX, 0.06, bowZ),
      new THREE.Vector3(-0.32 * S, 0.06, 0.55 * S)
    ]),
    additiveLine(COLORS.ice, 0.45)
  )
  group.add(bowWave)

  return group
}

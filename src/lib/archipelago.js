// Procedural unlabelled littoral archipelago + bathymetry generator.
// Zero external tile requests, zero real-world coordinates, ~0 ms generation.

function mulberry32(seed) {
  let a = seed >>> 0
  return function () {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function buildPerm(seed) {
  const rand = mulberry32(seed)
  const p = new Uint8Array(512)
  const base = new Uint8Array(256)
  for (let i = 0; i < 256; i++) base[i] = i
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const tmp = base[i]
    base[i] = base[j]
    base[j] = tmp
  }
  for (let i = 0; i < 512; i++) p[i] = base[i & 255]
  return p
}

function fade(t) {
  return t * t * t * (t * (t * 6 - 15) + 10)
}

function lerp(a, b, t) {
  return a + t * (b - a)
}

function grad2(hash, x, y) {
  switch (hash & 7) {
    case 0:
      return x + y
    case 1:
      return -x + y
    case 2:
      return x - y
    case 3:
      return -x - y
    case 4:
      return x
    case 5:
      return -x
    case 6:
      return y
    default:
      return -y
  }
}

function noise2D(perm, x, y) {
  const X = Math.floor(x) & 255
  const Y = Math.floor(y) & 255
  const xf = x - Math.floor(x)
  const yf = y - Math.floor(y)
  const u = fade(xf)
  const v = fade(yf)

  const aa = perm[perm[X] + Y]
  const ab = perm[perm[X] + Y + 1]
  const ba = perm[perm[X + 1] + Y]
  const bb = perm[perm[X + 1] + Y + 1]

  const x1 = lerp(grad2(aa, xf, yf), grad2(ba, xf - 1, yf), u)
  const x2 = lerp(grad2(ab, xf, yf - 1), grad2(bb, xf - 1, yf - 1), u)
  return lerp(x1, x2, v)
}

function ridgedFbm(perm, x, y, octaves = 5) {
  let sum = 0
  let amp = 0.52
  let freq = 1.0
  let weight = 1.0
  for (let i = 0; i < octaves; i++) {
    let signal = 1.0 - Math.abs(noise2D(perm, x * freq, y * freq))
    signal *= signal
    signal *= weight
    weight = Math.min(1, Math.max(0, signal * 1.8))
    sum += signal * amp
    freq *= 2.08
    amp *= 0.48
  }
  return sum
}

function smoothFbm(perm, x, y, octaves = 4) {
  let sum = 0
  let amp = 0.5
  let freq = 1.0
  for (let i = 0; i < octaves; i++) {
    sum += noise2D(perm, x * freq, y * freq) * amp
    freq *= 2.02
    amp *= 0.5
  }
  return sum
}

/**
 * Closed patrol circuit through the strait: southbound on the west lane, northbound on
 * the east lane (each vessel leg keeps the channel's centre to port), joined by
 * semicircular turns. Lanes are placed either side of the middle of the open water at
 * each latitude, kept a margin clear of the shore, so the two legs never overlap.
 * Returns normalized (xn, zn) points in order along the circuit.
 */
function buildPatrolCircuit(heights, gw, gh, channelCenterX) {
  // Lanes run between these latitudes; turns extend past them. The north end stops
  // short of the narrows between the western fjord wall and the northern skerry.
  const LANE_NORTH_Z = -0.44
  const LANE_SOUTH_Z = 0.6
  const NAVIGABLE = -10 // metres: shallower than this counts as shore
  const SHORE_MARGIN = 0.06 // normalized (~13 world units at the default size)
  const MAX_SCAN = 0.3 // don't let a lane wander out where the strait opens to sea
  const MIN_SEP = 0.035
  const MAX_SEP = 0.1
  const STATIONS = 61
  const zSpan = 0.75

  const depthAt = (xn, zn) => {
    const i = Math.min(gw - 1, Math.max(0, Math.round(((xn + 1) / 2) * (gw - 1))))
    const j = Math.min(gh - 1, Math.max(0, Math.round(((zn + 1) / 2) * (gh - 1))))
    return heights[j * gw + i]
  }

  // Open water either side of the channel centre at each station
  const zs = []
  const lo = []
  const hi = []
  for (let k = 0; k < STATIONS; k++) {
    const zn = -zSpan + (2 * zSpan * k) / (STATIONS - 1)
    const c = channelCenterX(zn)
    let l = c
    let r = c
    while (c - l < MAX_SCAN && depthAt(l - 0.004, zn) < NAVIGABLE) l -= 0.004
    while (r - c < MAX_SCAN && depthAt(r + 0.004, zn) < NAVIGABLE) r += 0.004
    zs.push(zn)
    lo.push(l + SHORE_MARGIN)
    hi.push(r - SHORE_MARGIN)
  }

  const smooth = (arr, passes) => {
    let a = arr.slice()
    for (let p = 0; p < passes; p++) {
      a = a.map((v, i) => 0.25 * a[Math.max(0, i - 1)] + 0.5 * v + 0.25 * a[Math.min(a.length - 1, i + 1)])
    }
    return a
  }

  // Smoothed middle of the usable water, then the widest lane separation that fits.
  // Erode (min over +/-4 stations) before smoothing so the
  // smoothed separation never exceeds what fits at any station (erosion radius 4
  // matches four radius-1 smoothing passes).
  const mid = smooth(lo.map((l, i) => (l + hi[i]) / 2), 4)
  const fit = mid.map((m, i) => Math.max(MIN_SEP, Math.min(MAX_SEP, m - lo[i], hi[i] - m)))
  const eroded = fit.map((_, i) => Math.min(...fit.slice(Math.max(0, i - 4), i + 5)))
  const sep = smooth(eroded, 4)

  const at = (arr, zn) => {
    const f = ((zn + zSpan) / (2 * zSpan)) * (STATIONS - 1)
    const i = Math.min(STATIONS - 2, Math.max(0, Math.floor(f)))
    const t = Math.min(1, Math.max(0, f - i))
    return arr[i] + (arr[i + 1] - arr[i]) * t
  }

  const pts = []
  const LANE_STEPS = 26
  const TURN_STEPS = 10
  const laneLen = LANE_SOUTH_Z - LANE_NORTH_Z
  // Southbound (+z) on the west lane
  for (let s = 0; s < LANE_STEPS; s++) {
    const zn = LANE_NORTH_Z + (laneLen * s) / LANE_STEPS
    pts.push({ xn: at(mid, zn) - at(sep, zn), zn })
  }
  // Southern turn, west lane to east lane, swinging south
  {
    const zn0 = LANE_SOUTH_Z
    const m = at(mid, zn0)
    const r = at(sep, zn0)
    for (let s = 0; s < TURN_STEPS; s++) {
      const a = Math.PI - (Math.PI * s) / TURN_STEPS
      pts.push({ xn: m + Math.cos(a) * r, zn: zn0 + Math.sin(a) * r })
    }
  }
  // Northbound (-z) on the east lane
  for (let s = 0; s < LANE_STEPS; s++) {
    const zn = LANE_SOUTH_Z - (laneLen * s) / LANE_STEPS
    pts.push({ xn: at(mid, zn) + at(sep, zn), zn })
  }
  // Northern turn, east lane to west lane, swinging north
  {
    const zn0 = LANE_NORTH_Z
    const m = at(mid, zn0)
    const r = at(sep, zn0)
    for (let s = 0; s < TURN_STEPS; s++) {
      const a = (Math.PI * s) / TURN_STEPS
      pts.push({ xn: m + Math.cos(a) * r, zn: zn0 - Math.sin(a) * r })
    }
  }
  return pts
}

/**
 * Generates a procedural littoral fjord & island archipelago DEM.
 * Coordinates are normalized into world meters (widthMeters x heightMeters)
 * with zero geographic labels.
 */
export function generateArchipelagoGrid({
  seed = 4917,
  segments = 196,
  widthMeters = 6400,
  heightMeters = 6400
} = {}) {
  const perm = buildPerm(seed)
  const permWarp = buildPerm(seed + 137)
  const gw = segments
  const gh = segments
  const heights = new Float32Array(gw * gh)

  // Channel centerline curve x(z): winds through the archipelago (-1..1 domain)
  const channelCenterX = (zn) => 0.22 * Math.sin(zn * 2.35 + 0.4) - 0.1 * Math.cos(zn * 1.4)

  // Key island / headland anchors in normalized (-1..1) space
  const headlands = [
    { x: -0.56, z: -0.32, rx: 0.46, rz: 0.58, h: 310 }, // rugged western fjord wall
    { x: -0.66, z: 0.42, rx: 0.42, rz: 0.48, h: 255 }, // southwest coastal headland
    { x: 0.55, z: -0.18, rx: 0.38, rz: 0.44, h: 245 }, // eastern barrier island
    { x: 0.42, z: 0.5, rx: 0.3, rz: 0.28, h: 175 }, // outer sentinel island
    { x: -0.04, z: -0.66, rx: 0.22, rz: 0.19, h: 145 }, // northern skerry island
    { x: 0.12, z: 0.14, rx: 0.14, rz: 0.12, h: 68 } // central rocky islet
  ]

  // Uncharted submerged shoals / pinnacles just below waterline (-9 m to -4 m)
  const submergedShoals = [
    { x: 0.0, z: -0.05, r: 0.11, peak: 52 }, // mid-strait, between the patrol lanes
    { x: 0.2, z: -0.42, r: 0.13, peak: 48 },
    { x: -0.22, z: 0.34, r: 0.12, peak: 46 }
  ]

  let min = Infinity
  let max = -Infinity

  for (let j = 0; j < gh; j++) {
    const zn = (j / (gh - 1)) * 2 - 1 // -1 (north) .. +1 (south)
    for (let i = 0; i < gw; i++) {
      const xn = (i / (gw - 1)) * 2 - 1 // -1 (west) .. +1 (east)

      // Domain warp for organic rocky fjord coastlines
      const wx = xn + 0.14 * smoothFbm(permWarp, xn * 1.9 + 3.1, zn * 1.9 - 1.7, 3)
      const wz = zn + 0.14 * smoothFbm(permWarp, xn * 1.9 - 2.4, zn * 1.9 + 4.2, 3)

      const ridge = ridgedFbm(perm, wx * 2.15 + 5.0, wz * 2.15 + 5.0, 5)
      const detail = smoothFbm(perm, xn * 6.5, zn * 6.5, 3)

      // Base seabed depth (-78 m to -38 m)
      let h = -68 + smoothFbm(perm, wx * 1.4, wz * 1.4, 3) * 26

      // Accumulate coastal headlands & islands
      let landMask = 0
      for (const isl of headlands) {
        const dx = (wx - isl.x) / isl.rx
        const dz = (wz - isl.z) / isl.rz
        const d2 = dx * dx + dz * dz
        if (d2 < 1.85) {
          const falloff = Math.exp(-d2 * 2.05)
          landMask += falloff * isl.h
        }
      }

      h += landMask * (0.42 + 0.88 * ridge) + detail * 14

      // Carve deep navigable littoral strait along the winding channel
      const cx = channelCenterX(zn)
      const chDist = Math.abs(xn - cx)
      const channelCarve = Math.exp(-(chDist * chDist) / (0.16 * 0.16))
      h -= channelCarve * 95

      // Add uncharted submerged rocky pinnacles near channel margins
      for (const sh of submergedShoals) {
        const dx = (xn - sh.x) / sh.r
        const dz = (zn - sh.z) / sh.r
        const d2 = dx * dx + dz * dz
        if (d2 < 2.2) {
          h += sh.peak * Math.exp(-d2 * 2.4) * (0.75 + 0.35 * ridge)
        }
      }

      // Gently taper far outer perimeter into open water / shelf
      const edgeR = Math.max(Math.abs(xn), Math.abs(zn))
      if (edgeR > 0.86) {
        const t = (edgeR - 0.86) / 0.14
        h = lerp(h, -58, t * t * 0.72)
      }

      heights[j * gw + i] = h
      if (h < min) min = h
      if (h > max) max = h
    }
  }

  // Patrol circuit: an oval loop through the strait, northbound on the east lane and
  // southbound on the west lane, sized to the open water actually carved at each latitude
  const patrolWaypoints = buildPatrolCircuit(heights, gw, gh, channelCenterX)

  return {
    heights,
    width: gw,
    height: gh,
    min,
    max,
    widthMeters,
    heightMeters,
    patrolWaypoints,
    markers: {
      // Key tactical markers in normalized (-1..1) space
      submergedHazard: { xn: 0.0, zn: -0.05 }, // matches the mid-strait shoal
      // Loiters mid-channel inside the patrol circuit, clear of both lanes
      darkContactLoop: { xn: 0.05, zn: 0.43, rx: 0.025, rz: 0.1 },
      aisLaneStart: { xn: 0.06, zn: -0.78 },
      aisLaneEnd: { xn: -0.14, zn: 0.78 },
      edgeRelays: [
        { xn: -0.5, zn: -0.28 },
        { xn: 0.52, zn: -0.16 }
      ]
    }
  }
}

import { ref } from 'vue'

// Colour themes. The page itself is themed in style.css through [data-theme] and the
// --rgb-* channel variables; this module holds the matching 3D scene palettes and
// switches between the two. COLORS and SCENE are mutable on purpose: the scene reads
// them every frame (link colours) and at build time (materials, terrain), so
// applyTheme() mutates them in place and then notifies the scene to rebuild.

export const THEME_OPTIONS = [
  { id: 'shift', label: 'Shift Cyan' },
  { id: 'synthwave', label: 'Synthwave' }
]

const STORAGE_KEY = 'shift-theme'

// Signal colours used by overlays, links and UAVs (0xRRGGBB)
export const COLORS = {}

// Everything else the scene needs, kept in one place per theme
export const SCENE = {}

const PALETTES = {
  shift: {
    metaThemeColor: '#02080d',
    colors: {
      cyan: 0x58dfff,
      ice: 0x8df3ff,
      steel: 0x56afde,
      green: 0x3ee08a,
      amber: 0xffc14d,
      coral: 0xff5d5d
    },
    scene: {
      // Hypsometric ramp: abyssal trench -> shoreline contour -> glacier crests
      terrain: [
        [0.0, 0x041d2e],
        [0.15, 0x115e8c],
        [0.215, 0x58dfff],
        [0.38, 0x177eb8],
        [0.62, 0x3b99cf],
        [0.84, 0x76b8e8],
        [1.0, 0xc8f6ff]
      ],
      // Vertical backdrop gradient, zenith to horizon (CSS colour strings)
      sky: ['#010407', '#02080d', '#03141f', '#072438', '#0e3c5c', '#175a82'],
      fog: 0x02080d,
      waterColor: 0x020a12,
      waterSun: 0x58dfff,
      keyLight: 0x58dfff,
      rimLight: 0x177eb8,
      ambient: 0x0c283d,
      silhouette: 0x03121c,
      // Horizon glow disc, centre to edge (r, g, b)
      horizon: [
        [156, 244, 255],
        [88, 223, 255],
        [23, 126, 184]
      ],
      stars: 0xa8e6ff,
      hullBody: [0x0a2333, 0x06283d],
      hullCabin: [0x0d3047, 0x0a3a57],
      navPort: 0xff5d5d,
      navMast: 0xcfefff
    }
  },
  synthwave: {
    metaThemeColor: '#0b0220',
    colors: {
      cyan: 0xff2e97,
      ice: 0xff9ad5,
      steel: 0x00e5ff,
      green: 0x2dffb2,
      amber: 0xffd23f,
      coral: 0xff5a3c
    },
    scene: {
      terrain: [
        [0.0, 0x12043a],
        [0.15, 0x3a0f8c],
        [0.215, 0xff2e97],
        [0.38, 0x7b2fff],
        [0.62, 0xb33dd6],
        [0.84, 0xff6ec7],
        [1.0, 0xffe1f4]
      ],
      sky: ['#05010f', '#0b0220', '#1a0638', '#3b0a5c', '#8a1c6e', '#ff5f8f'],
      fog: 0x0b0220,
      waterColor: 0x0c0224,
      waterSun: 0xff2e97,
      keyLight: 0xff2e97,
      rimLight: 0x7b2fff,
      ambient: 0x2a0b4a,
      silhouette: 0x12052e,
      horizon: [
        [255, 190, 120],
        [255, 46, 151],
        [123, 47, 255]
      ],
      stars: 0xffd6f5,
      hullBody: [0x1c0b3d, 0x2a0a55],
      hullCabin: [0x2a1058, 0x3a0f78],
      navPort: 0xff3b3b,
      navMast: 0xffe6fb
    }
  }
}

export const theme = ref('shift')

const listeners = new Set()

/** Called after the palettes change, so the 3D scene can recolour itself. */
export function onThemeChange(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function isTheme(id) {
  return Object.prototype.hasOwnProperty.call(PALETTES, id)
}

export function applyTheme(id, { persist = true } = {}) {
  if (!isTheme(id)) id = 'shift'
  const p = PALETTES[id]
  theme.value = id
  Object.assign(COLORS, p.colors)
  Object.assign(SCENE, p.scene)

  if (typeof document !== 'undefined') {
    const root = document.documentElement
    if (id === 'shift') root.removeAttribute('data-theme')
    else root.setAttribute('data-theme', id)
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', p.metaThemeColor)
  }
  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, id)
    } catch {
      // storage can be blocked (private mode); the theme still applies for this visit
    }
  }
  listeners.forEach((fn) => fn(id))
}

/** Apply the saved theme (or the default) before the app mounts, so first paint is right. */
export function initTheme() {
  let saved = null
  try {
    saved = localStorage.getItem(STORAGE_KEY)
  } catch {
    // ignore
  }
  applyTheme(saved && isTheme(saved) ? saved : 'shift', { persist: false })
}

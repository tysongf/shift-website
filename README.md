# Shift Coastal Technologies: Stealth Web Presence

A single-page launch site for **Shift Coastal Technologies**, built on a Tactical Maritime Synth visual engine: Vue 3 for the interface, and a procedural Three.js seascape that sits behind the page and reacts to scrolling.

![Hero section over the procedural coastal scene](docs/screenshot.jpg)

## What is on the page

| Section | Content |
|---|---|
| Hero | Positioning statement, calls to action, three capability cards |
| Thesis | Why legacy maritime systems break near shore, and the single-architecture answer |
| Perception | Interactive sensor-fusion scope covering six modalities (marine and 4D radar, forward sonar, 3D LiDAR, transponder pairing and dark-contact isolation, auto-cued optics, COLREGs guidance) |
| Edge // Cloud | Link-condition simulator with `Link Nominal`, `Contested / Blackout` and `Reconnected, Delta Sync` states, synchronised with the 3D scene |
| Missions | The software-defined uncrewed littoral fleet, with mission cards |
| Briefing (nav: Talent) | Confidential briefing terminal with tracks for investors, strategic partners and engineering talent, using `mailto` launch and one-click clipboard copy, with no trackers |

## The 3D scene

The background is generated entirely in code, with no textures, models or tile requests.

- **Terrain:** a procedural fjord and island archipelago, with a winding navigable strait, submerged shoals and tide lines around the coast.
- **Water:** a reflective dark ocean with generated wave normals, plus a star field and horizon glow.
- **Tactical layer:** an autonomous surface vessel on a one-way patrol circuit, radio towers, two fixed-wing UAVs, a counter-UAV monitor that detects and identifies aircraft, a paired AIS contact, a dark contact with optical cueing, a submerged-hazard marker and edge-to-cloud relay arcs.
- **Camera:** one continuous orbit that descends from a high overview to sea level as you scroll. It rotates in a single direction, and its speed and turn rate are capped, so a fast scroll never whips the view around.
- **Link state:** the relay arcs and datalinks change colour and behaviour with the Edge // Cloud simulator.

### Scene settings

A small button in the bottom-left corner opens the settings panel:

| Control | Range | Default |
|---|---|---|
| Theme | Shift Cyan, Synthwave | Shift Cyan |
| Waves | 0 to 10x | 1.5x |
| Glow | 0 to 4x | 0.7x |

The chosen theme is remembered in the browser (`localStorage`, key `shift-theme`). The glow control is disabled on low-power devices, where the bloom pass is skipped.

### Devices and motion

- **Low-power tier:** narrow screens, touch-first devices and machines with four or fewer cores get fewer stars, fewer tide lines, a smaller reflection texture and no bloom.
- **Reduced motion:** with `prefers-reduced-motion`, ambient animation (vessel, UAVs, water, tides) slows to a crawl and the idle camera sway is removed.
- **Background tabs:** the scene stops animating while the tab is hidden.

## Getting started

Requires Node.js 18 or newer.

```bash
npm install
npm run dev       # http://localhost:5173
npm run build     # production build in dist/
npm run preview   # serve the production build locally
```

## Project structure

```
index.html
src/
  main.js                       App entry, applies the saved theme before first paint
  style.css                     Global styles and both colour themes
  App.vue                       Page layout, sections and scroll tracking
  components/
    CoastalScene.vue            Three.js scene, camera tour, settings panel
    SensorFusionMatrix.vue      Interactive sensor-fusion scope (SVG)
    EdgeCloudArchitecture.vue   Link-condition simulator
    BriefingTerminal.vue        Confidential briefing terminal
  lib/
    archipelago.js              Procedural terrain, patrol circuit and marker positions
    tacticalAssets.js           Builders for the vessel, UAVs, towers, stars and rings
    themes.js                   Theme palettes for the 3D scene and the theme switcher
docs/screenshot.jpg             README screenshot
```

## Customising

- **Colour themes:** page colours are CSS variables at the top of `src/style.css`. Translucent tints use channel variables (`rgba(var(--rgb-cyan), 0.3)`), so a theme only needs to override the variables. The matching 3D palette lives in `src/lib/themes.js`. To add a theme, add a `[data-theme='name']` block to the CSS, a palette to `themes.js`, and an entry in `THEME_OPTIONS`.
- **Camera tour:** each section has one entry in `CAMERA_WAYPOINTS` in `CoastalScene.vue` (bearing, distance, height and look-at point). `MAX_CAM_SPEED` and `MAX_CAM_TURN` set the speed caps.
- **Terrain and patrol route:** the island layout, strait and patrol circuit are generated in `archipelago.js` from a fixed seed, so the scene is identical on every load.

## Performance

Measured on the current production build:

- The first load ships about 50 KB gzipped (HTML, CSS and the app script together), before fonts.
- The WebGL scene loads afterwards as a separate lazy chunk, with Three.js split into its own file, so the page is readable before the 3D scene appears.
- The whole `dist/` folder is under 1 MB.

These figures will drift as the site changes. Re-run `npm run build` to see the current sizes.

## Deployment

The site is fully static. On Render (or any static host), use:

| Setting | Value |
|---|---|
| Build command | `npm install && npm run build` |
| Publish directory | `dist` |

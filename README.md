# Dendroidal Orange Coral — Realtime Three.js Specimen Study

Interactive, zero-asset procedural 3D recreation of a fleshy dendroidal branching coral on a pure white studio sweep, built with Three.js (WebGL2) and a custom sparse Lipschitz-culled Projected Surface Nets SDF mesher.

## Live Demo
- https://coral.alwaystired.me *(or https://orange-coral-specimen.vercel.app)*

## Highlights
- **Procedural Organic SDF Anatomy:** 5 concentric whorls of branching arms (`4,116` tapered capsule & acrosphere primitives) polygonized into a single watertight mesh with exact analytical SDF normals, smooth webbed Y-forks, a pinched chartreuse-cream oral rosette, and crusty coralline live-rock base.
- **Physically-Inspired Fleshy Shading:** Custom `MeshPhysicalMaterial` GLSL extension with subsurface wrap scattering, thickness-driven backlit translucency, baked 5-ray volumetric 3D SDF AO, pre-baked seamless `256×256` triplanar epidermis/limestone detail maps, and knob-concentrated wet mucus clearcoat.
- **60 FPS Performance:** Direct-to-screen WebGL2 rendering (4 draw calls total), throttled soft shadow updates, and an adaptive DPR guard.
- **Hydrostatic Breathing Animation:** Seamless multi-speed GPU vertex shader breathing swell, laminar current sway, and micro acrosphere flutter with synchronized animated shadows.

## Quick Start
```bash
npm install
npx vite --open /coral.html
```

## URL Query Parameters
- `?cam=hero|wide|closeup|seam|top|back` — Deterministic camera presets
- `?q=0..3` — Quality tiers (`q=2` default, `q=3` flagship)
- `?demo` — Smooth studio auto-orbit
- `?debug` — Live GPU, FPS, draw-call, and triangle telemetry
- `?clean` — Hide HUD overlays

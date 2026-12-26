# havardvikesland.com

A "something great is coming" page: one scene (a total eclipse over snowed-in peaks, a long-legged elephant pacing a flooded salt flat, a procession of floating marble slabs, a rocket waiting on the far shore) lit by a light that follows the cursor. There are no instructions on the page: what reacts, and how, is left to be discovered.

Plain static files, no build step and no libraries:

| File | What it is |
| --- | --- |
| `public/index.html`, `public/styles.css` | Markup, meta tags, type and layout |
| `public/main.js` | WebGL2 engine, layout, interaction, simulation |
| `public/shaders.js` | All GLSL: the baked set, the moving scene, water, post |
| `public/sound.js` | Synthesized sound |
| `public/fonts/` | Geist (SIL Open Font License), self-hosted |
| `public/still.jpg` | The scene as a photograph, shown where WebGL2 is missing |
| `public/favicon.svg`, `public/og-image.jpg` | Tab icon and social share preview |

How a frame is made:

1. **The set** (sky, corona, stars, ray-marched eroded terrain) never moves, because the camera doesn't. It is rendered once at display resolution, a few rows per frame, and supersampled 24 times over the first seconds.
2. **The scene** (elephant, slabs, rocket, water, lights) is traced every frame, each object only inside its own bounds. Reflections in the water look up the baked set. The render resolution adapts to the GPU.
3. **Temporal accumulation** resolves the jittered scene at display resolution. The set shows through behind it texel for pixel, so it is never scaled or blurred.
4. **Bloom, tone curve, grain.**

The water is a wave simulation on the GPU (a height grid stepped with the wave equation, ping-ponging two float textures). Dragging draws a stick through it; taps, footsteps and falling slabs drop into it. The floating slabs are small rigid bodies simulated in JavaScript: the light gathers them into a swirling clump, they push each other apart, tumble, and drift home.

Debug URL options:

| Option | Effect |
| --- | --- |
| `?scale=1` | Pins the render scale of the moving parts |
| `?still=9` | Simulates to 9 s, freezes, and accumulates a clean still |
| `?light=0.43,0.6` | Puts the light at that fraction of the window |
| `?bake=8` | Samples per pixel for the set |
| `?fixed`, `?substeps=N` | 1/60 s per simulation step whatever the frame rate; N steps per frame (for slow machines) |

To renew `still.jpg` and `og-image.jpg`, capture `?scale=1&still=9&light=0.43,0.6` at 1680×1050 (type hidden) and 1200×630. `<html data-frames>` counts accumulated frames; a dozen is enough.

## The game (separate site)

`gtcv6/` holds **Grand Theft Cappes Vei 6**, a small 3D browser game set on Cappes vei 6 in Fjellet. It is its own Cloudflare Worker with its own `wrangler.jsonc` and is meant for a subdomain. It does not touch this page. See [`gtcv6/README.md`](gtcv6/README.md).

## Run locally

```bash
python3 -m http.server 8080 --directory public
```

Then open http://localhost:8080.

## Deploy (Cloudflare Workers, from GitHub)

The repo is connected to the `havardvikeslandcom` Worker in Cloudflare. `wrangler.jsonc` tells it to serve the static files in `public/`, so there is no build step: every push to `main` deploys automatically.

Custom domains (`havardvikesland.com`, `www.havardvikesland.com`) are attached under the Worker's **Settings → Domains & Routes**.

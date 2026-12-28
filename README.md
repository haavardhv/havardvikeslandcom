# havardvikesland.com

A "something great is coming" page: one scene (a traveller with a suitcase at the foot of a floating staircase, which winds up around a colossal long-legged elephant to the open hatch of the rocket on its back, on a flooded salt flat under a small, distant total eclipse). A small light shows the way up the stairs until the cursor takes it over. There are no instructions on the page: what reacts, and how, is left to be discovered.

Plain static files, no build step and no libraries:

| File | What it is |
| --- | --- |
| `public/index.html`, `public/styles.css` | Markup, meta tags, type and layout |
| `public/main.js` | WebGL2 engine, layout, interaction, simulation |
| `public/shaders.js` | All GLSL: the baked set, the moving scene, water, post |
| `public/elephant.js` | The elephant's behaviour and motion: states, blending, springs, legs |
| `public/fire.js` | The fire of the rocket: runs the gas simulation |
| `public/sound.js` | The pad, the reverb and the mix. Off until switched on |
| `public/audio/` | Recordings, fetched only once sound is on (sources below) |
| `tools/engine_sound.py` | Makes the sound of the rocket engine |
| `public/fonts/` | Instrument Serif (headline) and Geist (small text), both SIL Open Font License, self-hosted |
| `public/still.jpg` | The scene as a photograph, shown where WebGL2 is missing |
| `public/robots.txt`, `public/sitemap.xml` | For search engines; the name itself is in the title, header and JSON-LD of `index.html` |
| `public/favicon.svg`, `public/og-image.jpg` | Tab icon and social share preview |

How a frame is made:

1. **The set** (sky, corona, stars, ray-marched eroded terrain) is infinitely far away, and the camera only slides, never turns, so it stays put. It is rendered once at display resolution, a few rows per frame, and supersampled 24 times over the first seconds. The salt on the lake bed is baked with it, as the resting camera sees it; only what lies outside while the camera glides in is worked out live.
2. **The scene** (elephant, stairs, rocket, traveller, water, mist, lights) is traced every frame, each object only inside its own bounds. Reflections in the water look up the baked set. The elephant is also drawn into a small volume of distances (72 × 96 × 36), half its layers each frame: rays step through that and only work out its full shape right at the skin. Flat noise is read from a texture.
3. **Temporal accumulation** resolves the jittered scene at display resolution, following each surface with motion vectors while the camera slides. The set shows through behind it texel for pixel, so it is never scaled or blurred.
4. **Light shafts, bloom, halation, a film-like tone curve (AgX), grain.**
5. **Dust**, some 500 small quads drawn onto the finished frame, hidden by what stands before them. Each one's place follows from its number and the time, so nothing is stored.

Frames are paced to the rhythm of the display (`onBeat()` in `main.js`): on fast ones every second or fourth beat is used, for 60 to 80 even frames a second. When frames come late the scene is rendered at a lower resolution (`adapt()`); a launch lowers it only while it lasts.

The water is a wave simulation on the GPU (a height grid stepped with the wave equation, ping-ponging two float textures). Dragging draws a stick through it; taps, footsteps and falling treads drop into it. The treads of the staircase are small rigid bodies on springs, simulated in JavaScript: they give under the light, a launch or a tap scatters them, and they find their places again.

The rocket's fire is a gas simulation in three dimensions, also on the GPU (`fire.js`, shaders under `FLUID_FRAG`). A box of 9 × 16 × 8 units around the elephant is cut into 72 × 128 × 64 cells, fewer on phones and slow machines. Each step carries velocity, heat and smoke along with the flow (MacCormack), adds lift, turbulence and what the engine blows in, solves for pressure on a staggered grid so that the gas stays together and swells where it burns, and lets the glow of the fire spread through the smoke. The platform and the elephant are walls to it. The scene shader walks through the volume, once for the view and once in the water. It is compiled shortly after the page appears, runs only from ignition until the smoke is gone, and takes no time otherwise. A coarse map of which blocks hold any gas lets rays jump over the empty ones, and everything it needs is set up a little at a time while the rocket rises.

The elephant is driven by a state machine (`idle` and its pastimes, `notice`, `flinch`, `call`, `salute`, `brace`, `gaze`). Each state describes a pose; those that still have weight are mixed, and returning to one that is fading out picks it up where it is. The mix is only a target for springs, which carry position and speed on, so any state can follow any other at any moment without a jump. To add one, add an entry to `STATES` in `elephant.js`.

The pad in `sound.js` has five voices that start close together, glide apart and close again on another chord, one breath every 28 seconds. `CHORDS` holds the notes and `TIMING` when each voice moves.

The sound of the engine follows the thrust, height and speed of the rocket (`engine()` in `sound.js`): distance dulls and quiets it, speed bends its pitch.

The composition is set by a few constants at the top of the scene state in `main.js` (`EYE`, `HORIZON`, `DISC`). `DECK`, `HATCH` and `SUN_R` have counterparts in `shaders.js` and must match them.

Debug URL options:

| Option | Effect |
| --- | --- |
| `?scale=1` | Pins the render scale of the moving parts |
| `?still=9` | Simulates to 9 s, freezes, and accumulates a clean still |
| `?still=12&cue=click@10,click@11` | Plays events into the still: `click`, `launch`, `land`, or a state such as `flinch`, each `@` a second |
| `?light=0.43,0.6` | Puts the light at that fraction of the window |
| `?eclipse=0.64,0.52` | Puts the eclipse that far from the middle, in half heights (right, up) |
| `?fluid=0` | Detail of the fire: 0 finest, 1, 2 |
| `?bake=8` | Samples per pixel for the set |
| `?fixed`, `?substeps=N` | 1/60 s per simulation step whatever the frame rate; N steps per frame (for slow machines) |

To renew `still.jpg` and `og-image.jpg`, capture `?scale=1&still=13` at 1680×1050 (type hidden) and 1200×630. `<html data-frames>` counts accumulated frames; a dozen is enough.

### Recordings

All from Epidemic Sound, cut and levelled:

| File | Title |
| --- | --- |
| `lake.mp3` | Water, Lap, Forest Lake, Lapping, Calm, Close, Oslo, Ostmarka 01 |
| `wind.mp3` | Wind, General, Open Field, Wide Noise 02 |
| `stir.mp3` | Water, Movement, Hand Movements In Water, Stirring 01 |
| `plunge.mp3` | Water, Impact, Throw Large Rock |
| `step.mp3` | Water, Movement, Steps, Wading, Gentle, Calm, Beach 01 |
| `trumpet.mp3` | Animals, Wild, Elephant African, Trumpet Roar, Short |
| `rumble.mp3` | Aircraft, Rocket, Space Shuttle, Launch From Distance, Rumble |

`roar.mp3` and `ignite.mp3` are not recordings. `tools/engine_sound.py` makes them from how a jet makes noise (turbulence, and pressure waves that steepen into the shocks heard as crackle), and cuts `rumble.mp3`.

The loops (`lake`, `wind`, `stir`, `roar`, `rumble`) carry 0.1 s of themselves on both sides. Their lengths are in `FILES` in `sound.js`.

## The game (separate site)

`gtcv6/` holds **Grand Theft Cappes Vei 6**, a small 3D browser game set on Cappes vei 6 in Fjellet. It is its own Cloudflare Worker with its own `wrangler.jsonc` and is meant for a subdomain. It does not touch this page. See [`gtcv6/README.md`](gtcv6/README.md).

## Changing something

Raise the `?v=` numbers in `public/index.html` (all to the same number) whenever a script or the stylesheet changes. `main.js` passes its own on to the files it imports, so a returning visitor's browser can never combine files from two versions. If the scene still fails to start, the page fetches everything anew and reloads once before it settles for `still.jpg`; `<html data-why>` then says why.

## Run locally

```bash
python3 -m http.server 8080 --directory public
```

Then open http://localhost:8080.

## Deploy (Cloudflare Workers, from GitHub)

The repo is connected to the `havardvikeslandcom` Worker in Cloudflare. `wrangler.jsonc` tells it to serve the static files in `public/`, so there is no build step: every push to `main` deploys automatically.

Custom domains (`havardvikesland.com`, `www.havardvikesland.com`) are attached under the Worker's **Settings → Domains & Routes**.

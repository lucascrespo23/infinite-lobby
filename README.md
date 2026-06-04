# The Infinite Lobby

A self-contained Three.js Backrooms-inspired virtual experience. It generates an endless Level 0-like space with yellow wallpaper, damp carpet, fluorescent hum, unreliable navigation, rare rest rooms, service-area bleed-through, no-clip anomalies, flooded tile spaces, service halls, and a director that ramps weird events over time.

Run it with:

```sh
node serve.mjs
```

Then open `http://127.0.0.1:5173`.

## Deploy on Vercel

This repo is configured as a static Vercel project.

1. Push the repo to GitHub.
2. In Vercel, choose **Add New Project** and import the GitHub repo.
3. Leave the framework preset as **Other** or **Static** if prompted.
4. Vercel will read `vercel.json`:
   - Build command: `node scripts/build-vercel.mjs`
   - Output directory: `public-dist`
5. Deploy.

The game is client-only. Multiple people can play at the same time because Vercel only serves static files; each player’s browser runs its own Backrooms simulation locally.

Controls:

- WASD: move
- Mouse: look
- Shift: sprint
- B: drop breadcrumb
- E: enter a nearby anomaly threshold
- L: toggle VHS treatment
- M: mute/unmute
- R: reset to the first room

Anomaly systems:

- Temporary wrong-door thresholds that lead to different level flavors.
- Blackout chains, map lies, distant footsteps, and room-order shifts.
- A dark echo entity that appears at the edge of the light, moves closer when ignored, and retreats when watched.
- Poolrooms-inspired flooded tile zones and Level 1-style service/pipe halls.

This is an original homage and not affiliated with A24, Kane Parsons, or any Backrooms wiki. Research references used for the feel and lore anchors:

- https://backrooms.fandom.com/wiki/Level_0
- https://en.wikipedia.org/wiki/The_Backrooms
- https://a24films.com/films/backrooms

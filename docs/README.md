# Docs media

| File | Used for | Made by |
|---|---|---|
| `media/banner-light.png`, `media/banner-dark.png` | README header (follows the GitHub theme) | `demo/render-brand.mjs` from `demo/brand.html` |
| `media/gestures.png` | README gesture board | `demo/render-brand.mjs` |
| `media/glasses-direct.png` | True-size crop of the real glasses app used in the banner and social preview | `demo/record-demo.mjs` |
| `media/demo.gif`, `media/demo.mp4` | README demo (real Fire TV recording) | `demo/record-tv-demo.mjs` with `demo/stage.html` (or `demo/record-demo.mjs` with an illustrated TV, no TV needed) |
| `media/tv-receiver.png` | README: the receiver app on the TV | `adb exec-out screencap -p` on the tested TV |
| `media/social-preview.png` | GitHub link previews (Settings → Social preview) | `demo/render-brand.mjs` |

The demo records the **real glasses app** (`glasses/dist`) sending commands through a **real GestureTV Worker** to a throwaway home. The receiver is the computer connector with a fake bridge, so no TV is touched; the TV in the video is an illustration that changes only when a command arrives. Captions say which gesture produces each command.

```sh
(cd glasses && npm ci && npm run build)
GESTURETV_RELAY_URL=https://<your test worker> GESTURETV_SETUP_TOKEN=<its setup token> node docs/demo/record-demo.mjs
node docs/demo/render-brand.mjs
```

`record-tv-demo.mjs` records the same take with a real Fire TV in place of the illustration (see its header). The recorders need `ffmpeg`; all scripts load Schibsted Grotesk from Google Fonts while rendering (the font is not shipped).

Art direction: [taste-skill](https://github.com/Leonxlnx/taste-skill) direction "The product performs": white sheet and black ink with one blue accent (`#1a4be0`), Schibsted Grotesk, and real interface at true size instead of decoration. Use a test Worker; the throwaway home is deleted afterwards.

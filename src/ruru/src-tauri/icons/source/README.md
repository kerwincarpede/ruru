# App icon source

Every file in `../` is generated from `app-icon.svg`, the ruru (morepork owl) on a near full-bleed tile. Edit the SVG, then regenerate.

From `src/ruru/`:

```sh
npm run tauri icon src-tauri/icons/source/app-icon.svg -- -o /tmp/ruru-icons
```

Then copy over the files that already exist in `src-tauri/icons/` (skip the generated `android/`, `ios/` and `64x64.png`), and copy `32x32.png` to `public/icon.png` for the favicon.

The icons for installing Ruru from a browser are in `public/` too. Make `icon-192.png` and `icon-512.png` by adding `-p 192 -p 512` to the command. Make `icon-maskable.png` at 512 from a copy of the SVG whose tile fills the whole square (`<rect width="1024" height="1024" fill="url(#tile)"/>`), as phones cut it to their own shape.

# App icon source

Every file in `../` is generated from `app-icon.svg`, the owl's eyes from `src/app/Owl.tsx` on a near full-bleed tile. Edit the SVG, then regenerate.

From `src/ruru/`:

```sh
npm run tauri icon src-tauri/icons/source/app-icon.svg -- -o /tmp/ruru-icons
```

Then copy over the files that already exist in `src-tauri/icons/` (skip the generated `android/`, `ios/` and `64x64.png`), and copy `32x32.png` to `public/icon.png` for the favicon.

The icons for installing Ruru from a browser are in `public/` too. Make `icon-192.png` and `icon-512.png` by adding `-p 192 -p 512` to the command. Make `icon-maskable.png` with `-p 512` from `app-icon-maskable.svg`, whose tile fills the whole square and whose eyes are smaller, as phones cut it to their own shape.

The docs site has the same logo in `src/ruru-docs/public/favicon.svg`, a copy of `app-icon.svg`, and `src/ruru-docs/src/components/Logo.astro`. Change them together.

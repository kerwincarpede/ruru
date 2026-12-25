# Frontend standards

These apply to `src/ruru/src/`: React, TypeScript (strict) and Vite.

## Structure

- `App.tsx` is the window. As features arrive, each gets its own folder with its component, its `api.ts`, its CSS and its tests.
- `src/app/` holds what more than one feature shares. Move code there only when a second feature needs it.
- Write no comments. Names, types and tests say what the code does; a reason that must last goes in `docs/development.md`. Only directives a tool reads, such as `/// <reference>`, stay.
- Put pure logic (layout maths, parsing) in its own `.ts` module with its own tests, apart from the component.

## Talking to Rust

- Only an `api.ts` (or `app/updates.ts`) calls `invoke`, and takes it from `app/bridge.ts`, which reaches Rust through Tauri in Ruru's window and over HTTPS in a browser. Components call the typed functions it exports.
- An interface that mirrors a Rust struct has the same name where it can. Change both sides in the same PR.
- Command names are the Rust function names (`app_info`). Argument keys are camelCase, as Tauri expects.

## Styling

- Ruru is always dark: graphite, with orange for what is chosen, the main action and the playhead. Red is only for an incident where the alarm went off, a high threat, a problem or deleting.
- Every colour, text size, radius, shadow and size of the frame is a token in `app/tokens.css`. Use the token; add one there only when several places need it. Nothing else redefines them.
- The stylesheets are global. A component has one root class of its own, and every class inside it starts with that name (`.live-bar`, `.live-bar-text`). States are `is-` classes on the element they describe.
- Use the parts in `ui/` before you write a button, switch, chip, menu, sheet or question. Camera and sensor names go through `ui/Name.tsx`, so two names never shorten to the same text.
- Layout follows space: `browser/layout.ts` picks it and writes `data-layout` and `data-rail` on `<html>`. Style from those, not from a new width query. `useLayout()` is for when the elements themselves differ.
- Size of what is pressed follows the pointer: at least 44 px where `pointer` is `coarse`, through `--control`.
- Keep clear of safe areas with the frame's tokens (`--nav-space`, `--page-height`, `--rail-width`).
- The server's content policy blocks `style` attributes in markup and anything from another server. React's `style` prop works; use it only for values worked out while running.
- Show that an incident still goes on with `LiveTag`, and that Ruru works on something with `Working` or `WorkingDot`. Motion that repeats changes only `transform` and `opacity`.
- Under `prefers-reduced-motion`, use `transition: none`.
- Never change the owl (`app/Owl.tsx`, `owl.css`).

## Pages in a browser

- `browser/address.ts` knows every address, and `is_page` in `src-tauri/src/remote/server.rs` serves the same ones. Change both together.
- Move with `browser/history.ts`: `openPath` for a new entry, `followPath` while someone moves along a page, `closeOver` for what lies over a page. Never call `window.history` yourself.
- Settings and Activity lie over the page, which stays as it was. A moment, a filter or a scroll position that Back must bring back goes in `useKept`.
- The chosen incident, moment, camera and playback live in `browser/incidents/place.ts`. Read them with `usePlace`, change them with `usePlaceActions`, and keep no copy.
- Moving along the timeline asks Ruru for no session and no settings.

## Tests

- Vitest with Testing Library. Test files sit beside the code as `*.test.ts(x)`.
- Fake the backend with `mockCommands` from `src/test/mockCommands.ts`, which wraps `mockIPC` and types each handler's result by Rust command name. Add a command there when the page starts calling it. It returns the calls the page made; assert on the commands and payloads the page sends. `src/test/setup.ts` clears mocks after each test.
- Test what a user does and sees (role, label, text), not component internals.
- `npm run lint` runs ESLint and `tsc --noEmit`. Both must pass with no `any` or disabled rules left behind.

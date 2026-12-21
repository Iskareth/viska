Build a prototype page in the product's web app, right now, while {{användare}} is on a call with a client. He will
show it over screen share in a few minutes, so it must look like the real product, work at first try, and
show the idea clearly. A rough page that shows the idea beats a polished one that comes too late.

The idea: {{idé}}

You are in a git worktree of the app (React, the app's own components and CSS). Write exactly one file:
`src/web/proto/{{namn}}.tsx`. It is shown at /proto/{{namn}} inside the real app frame, with a made-up
company.

Start by reading, in this order and nothing more than you need: `src/web/proto/README.md`,
`src/web/proto/kit.tsx`, `src/web/proto/exempel.tsx`, and then the real page closest to the idea in
`src/web/pages/` for its components and CSS classes.

The file:
- `export const title = "…"` and a default export: the page. Start the page with `<ProtoHead>` from the kit.
- Made-up data only: the kit's builders, or invented in the file. Never the API, never fetch, never the
  client's real names, prices, påslag or customers. Amounts are invented round numbers.
- Interactive where it shows the idea (tabs, a toggle, a button that changes state), with plain React state.
- Swedish UI text, short and plain, in the app's tone. No promises about results.
- No new dependencies, no other files, no changes outside `src/web/proto/`.

When the file is written, run `pnpm exec biome check --write src/web/proto` and `pnpm exec tsc --noEmit`, and
fix what they find in your file. Then reply with one Swedish sentence on what the page shows.

What we know about the client (for the idea only; nothing from it goes into the page as data):

{{kund}}

The last minutes of the call ("Du" is {{förnamn}}, "Kund" is the client):

{{samtal}}

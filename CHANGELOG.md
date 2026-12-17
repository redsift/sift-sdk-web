# Changelog

## Unreleased

- `registerHostedTool` registers through the WebMCP specification's `window.toolManager` when the browser has it, and falls back to Chrome's `document.modelContext` as before. The flat definition is translated to the specification's `naturalLanguageProperties` shape, with `{}` for a missing `outputSchema`.
- `registerHostedTool` now works under the local Red Sift SDK. When the view and its single pinned client origin are both loopback origins, the view announces each tool to the client and runs the calls it relays, since the native WebMCP path only serves approved Red Sift shells. Production shells are unaffected. See "Under the local Red Sift SDK" in the README.

## 3.1.1

- Type the optional `credentialChannel` on `PresentViewParams` and document how a mounted view can receive a fresh API token after a 401. SDK 3.1.0 already forwards this field at runtime.

## 3.1.0

- Add scoped WebMCP tool registration to both Sift view APIs. Products can define read-only or state-changing tools with input schemas and asynchronous execution. The browser exposes them only to the active approved shell. View teardown or explicit cleanup revokes tools and signals in-flight calls.

## 3.0.1

- Add `params.completed` to `loadViewCallback`: `false` for an HTML preview
  while promised data is pending, `true` for synchronous and resolved results,
  including HTML-only results and promises resolving to `undefined`. Result
  payloads and callback ordering are unchanged. Consuming sifts must be rebuilt
  with this SDK to expose the signal to their host.

## 3.0.0

The first release since the 2.0.3 published in 2021. It contains three rounds
of work — security hardening, toolchain and packaging, then types and
documentation — and this is the first version in which any of it reaches a
consumer.

### Breaking

- **An unresolvable client origin now throws** instead of falling back to
  accepting and posting to any origin. That fallback kept a broken deployment
  working at the cost of running unpinned, with nothing looking wrong while
  every message was readable by any embedder. Pass `clientOrigin` explicitly,
  or `clientOrigin: '*'` to accept the unpinned behaviour.
- **`event.source` is checked strictly.** Inbound messages are accepted only
  from the embedding window. Two exceptions are gone: one for an absent
  `source`, which covered a sender that had since closed, and one for this
  window posting to itself. A client does neither, so the check is now simply
  "must be the embedding window". A view that is not embedded still works,
  since `parent === window` there.
- **The trusted origin set is exactly the client**; the view's own origin is no
  longer added to it.
- **Plugins receive `{ notifyClient }`** as their context rather than the whole
  view. It is the view's own method, so a sift overriding `notifyClient` still
  sees what its plugins send.
- **ESM only.** The package publishes `.mjs` bundles behind an `exports` map,
  with no CommonJS or UMD build. The 2.0.3 "UMD" build was not usable as one
  anyway — loaded via a script tag it threw `ReferenceError: require is not
defined`.
- **React is no longer bundled** and is an optional peer dependency. In 2.0.3
  the React entry point bundled its own copy of React and threw
  `TypeError: Cannot read properties of null (reading 'useState')` when used.
- **Outbound messages are pinned** to the resolved client origin instead of
  being posted to `'*'`.

### Added

- **TypeScript declarations** for the whole public surface, wired through the
  `exports` map, with the protocol documented in TSDoc.
- **A README** documenting the postMessage protocol in all four directions, the
  lifecycle, the origin model, and the plugins.
- `SiftView.destroy()`, and plugin cleanup when a `useSiftView` component
  unmounts.
- Three test suites over the built bundles: behavioural (`test/smoke.mjs`),
  runtime-vs-declaration export parity (`test/export-parity.mjs`), and
  class-vs-hook parity (`test/hook-parity.mjs`, which renders the hook for
  real — the first runtime coverage the React entry point has had).

### Changed

- `SiftView` and `useSiftView` are now the same implementation underneath
  (`src/lib/view-core.js`), so they cannot disagree about the protocol or its
  security. They previously duplicated all of it.
- Inbound messages cannot reach lifecycle or dispatch internals, `Object`
  prototype members, or the outbound emitters, on either the view or the
  controller side.
- The controller uses `addEventListener` rather than assigning `onmessage`, so
  it no longer clobbers other listeners on the worker scope.
- `loadView` failures are reported as `loadViewFailedCallback` instead of
  leaving the view waiting: a throw, a non-object return, and a rejected `data`
  promise are all covered.
- `showOAuthPopup` no longer lets a caller-supplied `subject` overwrite the
  hash derived from `email`.
- `sync-history` maps a `POP` from the client onto `replace`, so browser
  back/forward no longer adds a duplicate entry inside the view; it also
  unsubscribes when stopped.
- `track-ui-activity` throttles to one message every 5 seconds and removes all
  its listeners on stop, including the capture-phase `scroll`.
- Toolchain: Rollup 4, ESLint 10 flat config, Prettier 3, husky 9, Babel 7
  current, pinned `cimg/node` in CI with lint, typecheck and test gates, and
  tag-driven publishing that verifies the tag matches `package.json`.
- `js-sha256` moved to 1.0.0, which keeps its `eval("require('crypto')")` Node
  branch behind the `node` export condition. That eval used to be inlined into
  both bundles: it produced a Rollup warning on every build and made
  `dist/sift-sdk-web.mjs` impossible to import in plain Node. Digests are
  unchanged, so the `subject` that `showOAuthPopup` derives from an email is
  byte-identical.
- `eslint-plugin-react` is gone, which is what allows ESLint 10. Its latest
  release supports eslint `^9.7` at most, and every rule it contributed needs
  JSX, a class component or ReactDOM — none of which exist here. `react-hooks`
  stays; it supports eslint `^10` and is the plugin that has caught real bugs.
  `@eslint/js` is now an explicit devDependency rather than one relied on
  transitively through eslint. ESLint 10 needs a newer Node than this package
  does, so that requirement is declared in `devEngines.runtime`; `engines`
  still says Node 18.18, which is the consumer contract and unaffected by a
  dev tool.
- `npm audit` reports no vulnerabilities, down from 17 (1 critical, 9 high).
  The dev tree is 302 packages, down from 424.

## 2.0.3 and earlier

No changelog was kept.

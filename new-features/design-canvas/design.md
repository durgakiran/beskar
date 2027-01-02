# Design pages

Status: proposal. Nothing here is built yet.

A new page type, **Design**, for designing app and web screens on a canvas. People edit it by hand as they would in Figma. Agents read and write the same document, so a design can be generated, corrected by a person, and then handed to a coding agent.

![Design page mockup](mockup.png)

*Mockup of the editor. The source is [mockup.html](mockup.html).*

## Place in the wider product

Teddox will be a hosted product where AI agents help across the software development cycle. An orchestrator agent coordinates the work, and a dashboard brings documents, whiteboards, designs and tickets together. **The goal is that people understand what is being built and why**, and can step in at any point.

In that product, a design page is where a person can see and correct an agent's intent *before* it becomes code. A wrong screen is quicker to spot and cheaper to fix than a wrong pull request.

```mermaid
flowchart LR
    Brief[Document: what and why] --> Sketch[Whiteboard: explore]
    Sketch --> Design[Design: what people will see]
    Design --> Approve{Person approves}
    Approve -->|asks for changes| Design
    Approve --> Build[Agents build the approved revision]
    Build --> Compare[Built screen compared with design]
    Compare --> Dash[Dashboard]
    Approve --> Dash
```

What this requires of Design:

- **Every agent change says why.** A write includes a one-sentence reason and the ticket it serves. Both appear beside the change.
- **Changes are shown visually.** Review shows before and after on the canvas, with a short plain-language summary. People shouldn't have to read a list of properties.
- **Approval applies to an exact revision.** Agents build only from an approved revision. Later edits show as "changed since approval".
- **Agents can ask.** When a choice belongs to a person, the agent places the options side by side and asks. The question and the answer stay with the design.
- **The result is checked.** After the build, a screenshot of the real screen is compared with the approved design, and differences are shown to a person.

### Shared across all tools

The dashboard can only give one clear picture if every tool records work in the same way. These four belong to the platform, and Design is simply their first user:

| Shared record | Contents |
| --- | --- |
| **Change set** | Who or which agent, why, which ticket, before and after revisions, kept or undone |
| **Approval** | Person, page, exact revision, time, note |
| **Question** | Asking agent, options, who should answer, the answer |
| **Link** | Connects tickets, documents, designs, pull requests and builds |

The dashboard reads these records. It should open with what needs a person's decision, then what changed and why, then what is at risk. A feed of raw agent activity would be complete but would not help anyone understand. The dashboard needs its own design document.

## Decisions to confirm

| Question | Recommendation |
| --- | --- |
| Separate page type, or a whiteboard mode? | Separate page type, `design`, sharing the whiteboard's engine, storage and sync. |
| What is the source of truth: layers or HTML? | Layers. HTML-like markup is how agents read and write them. |
| Build on Glideboard or Glideline? | Glideline as the engine. A new `glidedesign` package supplies the UI and reuses Glideboard's canvas host. |
| New storage tables? | No. Reuse the whiteboard v2 draft, checkpoint, publish and history tables. |
| How do agents connect? | Through one Teddox MCP server covering all tools. Design is a module in it, and no browser tab is needed. |
| Who do agents act as? | Themselves. Each agent has its own identity, and records the person or orchestrator it works for. |

### Why a separate page type

A whiteboard is for thinking: loose ink, sketchy strokes, sticky notes. A design needs exact values, nested layout and reusable styles. Almost every default differs, including tools, inspector, snapping, fonts and export. One page type with a mode switch would fill both toolbars with controls that only work half the time.

The two should still connect:

- **Whiteboard to design:** select a sketch and choose **Turn into design**. The sketch goes to the agent as reference, and the result opens on a new design page.
- **Design in documents:** embed a published screen in a document, as whiteboards are embedded today.
- **Annotations:** arrows, sticky notes and pen remain available on a design page for flows and feedback. They sit outside screens and never appear in handoff.

### Why layers are the source of truth

Claude Design-style tools generate code. Figma stores layers. Storing raw HTML makes generation easy, but dragging, multiplayer merging and precise edits become hard. Storing layers keeps all three, and Glideline already works this way.

The layer model is therefore limited to **what maps cleanly to CSS**. Every layer has one obvious HTML equivalent, so converting to markup and back loses nothing.

## What we can reuse

| Already there | Use in Design |
| --- | --- |
| Glideline store, schema, migrations, undo | As is |
| Nested frames, reorder, lock, hide, align, snap, resize | As is, extended for auto layout |
| Yjs sync that merges individual properties | As is. Two people can change fill and width of one layer without conflict. |
| Draft, checkpoint, publish, history and asset APIs (v2) | As is, behind a page type check |
| `createCanvasToolServer`, mutation policy | The pattern carries over. The tools themselves are diagram-oriented, so Design needs its own. |
| Portable fragments | Copying between whiteboards and designs |

## What has to change

I checked these in the current code. They are the real cost of the feature.

1. **Styling is too coarse.** Text has four sizes and strokes have four widths (`glideline/src/styles.ts`). Design needs exact numbers, weights, line height, shadows, gradients and per-corner radius. This calls for new layer types, leaving whiteboard shapes untouched.
2. **Shapes are drawn flat.** Each shape is its own absolutely positioned element, clipped only by its nearest clipping frame's rectangle (`glideboard/src/Canvas.tsx:301`). Nested clipping, rounded clipping and group opacity need elements nested as the layers are.
3. **There is no auto layout.** Positions come directly from stored `x` and `y`. They all pass through `getShapeLocalTransform` (`glideline/src/transform.ts:127`), which gives one place to add computed layout.
4. **Containers are recognized by name.** Clipping checks for `type === 'frame'`, and the layers panel for `'frame'` or `'group'`. These become capabilities a layer type declares.
5. **Glideboard's UI is fixed.** Its tools, toolbar and panels are wired in, and its canvas and sync modules are not exported.
6. **Publishing rejects unknown content.** `server/whiteboard-runtime/extract-assets.mjs` allows a fixed list of shape types and record kinds. Without an update, a design would save normally and then fail to publish.
7. **Page type is inferred from storage.** Several queries report any page with a whiteboard row as `'whiteboard'` (`server/editor/queries.go`, `server/space/queries.go`). They must trust `core.page.type` for designs.
8. **Server-side edits arrive slowly.** Browsers sync peer to peer and check the server every 60 seconds (`WhiteboardEditorV2.tsx:327`). An agent saving through the API could take up to a minute to appear.

9. **Comments belong to documents.** `core.comment_threads` refers to a `document_id`. Comments on a design layer need a broader target.
10. **Tickets have tables but no API.** `project.projects`, `project.tickets` and `project.ticket_links` exist in the database, with no server routes or UI. Linking a design to a ticket depends on that work.

## Document model

Stored as Glideline records in the same Yjs document format as whiteboards.

| Record | Purpose | HTML equivalent |
| --- | --- | --- |
| `design-frame` | Screens, containers, rectangles, circles | `div` |
| `design-text` | Text with exact typography | `p`, `h1`, `span` |
| `design-image` | Uploaded image with fit and crop | `img` |
| `design-icon` | Sanitized SVG | `svg` |
| `design-instance` | Use of a component, with overrides | Component |
| `token` | Named color, size, font or shadow | CSS variable |

A top-level `design-frame` on a page is a **screen**.

```ts
type Value<T> = T | { token: string };          // literal, or a reference to a token
type Size = number | 'hug' | 'fill';

interface DesignFrameProps {
  width: Size; height: Size;
  minWidth?: number; maxWidth?: number;
  layout:
    | { mode: 'free' }
    | { mode: 'row' | 'column'; gap: Value<number>; padding: [Value<number>, Value<number>, Value<number>, Value<number>];
        align: 'start' | 'center' | 'end' | 'stretch';
        justify: 'start' | 'center' | 'end' | 'between'; wrap: boolean };
  fills: Fill[];                                // solid, linear gradient or image
  border?: { width: Value<number>; color: Value<string> };
  radius: [Value<number>, Value<number>, Value<number>, Value<number>];
  shadow?: Value<Shadow[]>;
  opacity: number;
  clip: boolean;
  codeName?: string;                            // e.g. TimeSlotList
  role?: 'button' | 'link' | 'input' | 'nav' | 'heading' | 'list';
}
```

`role` and `codeName` record intent, which helps a coding agent more than pixel values do.

**Tokens** are separate records, so concurrent edits to different tokens merge. Deleting one that is in use asks for a replacement or writes its value into the layers. `token` is a new record kind in Glideline, which today treats unknown kinds as opaque.

**Components:** the main component is an ordinary frame marked as a component. An instance stores the component's ID and its overrides, keyed by layer ID. Its contents are derived and never stored. Variants come later.

## Layout

Computed layout is **never written to the document**. If it were, each browser would save slightly different text measurements and collaborators would overwrite each other.

- A `LayoutService` in Glideline computes position and size for children of row and column frames. Transforms, hit testing, snapping and bounds read from it.
- `free` children keep using stored `x` and `y`.
- Dragging inside a row or column changes the order. Dragging out converts to free placement at the same spot.
- Only the affected screen is recalculated, up to the nearest fixed-size ancestor.

**Engine:** I recommend [Yoga](https://www.yogalayout.dev/), which implements flexbox outside the browser. Selection, culling and tests can then use geometry for screens that aren't mounted. The alternative is browser flexbox with measurements read back: exact by definition, but available only for mounted content. The risk with Yoga is text wrapping that differs from the browser, so the first phase tests exactly that.

## Rendering

- Each screen renders as one nested HTML tree, positioned from the computed layout.
- Screens outside the viewport are unmounted. Zoomed far out, they can show a cached image.
- Annotations keep today's flat renderer on a layer above.
- Preview, thumbnails and agent screenshots all use this renderer, so everyone sees the same result.
- The existing SVG exporter does not cover design layers. Design export uses a browser screenshot for PNG and the markup serializer for HTML.

## Packages

```text
glideline      engine: + LayoutService, token records, container capabilities
glideboard     whiteboard UI: + exports its canvas host at /host
glidedesign    new: design layers, renderer, tools, inspector, markup, agent tools
ui             DesignEditor route and a thin page wrapper
```

`glideboard/host` exposes what both products need: controller, input and touch handling, selection overlays, sync and asset import. The renderer, tool list and panels become parameters. Extract it without changing whiteboard behavior, and merge that separately before Design depends on it.

## Server

- Migration: add `'design'` to `chk_page_type`, keeping `'document'`, `'whiteboard'` and `'project'`.
- A design also gets a row in `whiteboard.whiteboard`. That table becomes generic canvas storage despite its name. Renaming it isn't worth the migration.
- Add `/api/v2/editor/space/{spaceId}/design/...` routes using the existing handlers. Each route checks the page type, so neither editor can open the other's pages.
- Fix the type inference in item 7, including space counts and the page tree that currently skips whiteboards.
- Extend the publish validator with the new layer types and `token`. `design-image` uses the same `assetId` rules as `raster-image`.
- Page permissions stay as they are. Designs use the existing page `view`, `edit` and `add_comment`.
- Approving is a new permission that only people can hold, so an agent can never approve its own work.

## Agents

### Markup instead of many small calls

Today's canvas tools create one shape per call. A screen may have 60 layers, and models are much better at writing markup than at placing shapes by coordinate. Design tools exchange a small HTML-like format:

```html
<Screen name="Pick a time" w="390" h="844" bg="$color.surface" col gap="$space.lg" p="24">
  <Text style="$type.title" role="heading">Thursday 14 January</Text>
  <Frame name="Time slots" code="TimeSlotList" role="list" w="fill" col gap="$space.md">
    <SlotRow time="09:30" />
    <SlotRow time="13:15" selected />
  </Frame>
  <Button label="Book 13:15" w="fill" />
</Screen>
```

The parser accepts only this vocabulary. Scripts, event handlers, external URLs and arbitrary CSS are rejected with an error the model can correct. Reads include layer IDs. Writes that keep those IDs update existing layers, which preserves comments and manual edits elsewhere.

### Tools

| Tool | What it does |
| --- | --- |
| `list_designs` | Find design pages and their screens |
| `read_design` | Return a page, screen or layer as markup |
| `screenshot_design` | Return a PNG of a screen or layer |
| `write_design` | Add a screen, or replace or extend a layer, from markup |
| `edit_design` | Apply small property changes by layer ID |
| `get_tokens`, `set_tokens` | Read or change tokens |
| `get_handoff` | Return everything needed to build an approved screen |
| `ask_person` | Ask a question with options. Shared by all tools. |
| `request_approval` | Ask a person to approve a revision. Shared by all tools. |

Every write takes a reason and, when there is one, a ticket. It returns the changed layer IDs, the new revision and **warnings**: overflowing text, clipped content, low contrast, values that match no token. Together with a screenshot, these let an agent check its own work.

`get_handoff` returns markup, resolved tokens, asset downloads, component names and a screenshot at the approved revision. A later mapping from design components to source files, such as `Button` to `ui/app/components/Button.tsx`, would let agents reuse the customer's existing components.

### How an agent edit reaches the canvas

```mermaid
sequenceDiagram
    participant H as Agent
    participant W as Design worker
    participant S as Teddox API
    participant B as Open editors
    H->>W: write_design(markup, baseRevision, reason, ticket)
    W->>S: Load latest draft
    W->>W: Parse, validate, apply, check
    W->>S: Save checkpoint (idempotent)
    S-->>B: "Draft changed" notice
    B->>S: Fetch and merge new updates
    W-->>H: Layer IDs, revision, warnings
```

- **Design worker:** a small Node service behind the Teddox MCP server. It runs headless Chromium with the same renderer, for identical fonts and screenshots. It is a separate container, so the Go API stays light.
- **Live updates:** after each checkpoint, the API sends a notice through the signaling server and browsers sync at once. The 60-second check remains as a fallback. Whiteboards benefit too.
- **Identity:** each agent is a Zitadel service account, added to a space with a role like any member. Edits show as "Design agent, for Kiran". Agents keep working when the person is offline, and one agent's access can be removed without affecting anyone else. Today's bearer login expects an existing Teddox user, so agent accounts need a registration step.
- **Isolation:** because this is hosted, each render job runs in a fresh browser context with no outside network access, and with limits on time, memory and number of jobs per customer.
- **Conflicts:** if the target layer changed since `baseRevision`, the write is refused and the current markup returned. Changes elsewhere merge.
- **Review:** each agent write is a change set that a person can keep or undo as a whole. Undo restores only properties still holding the agent's value, so later manual edits survive.
- **Limits:** agents can't publish or delete pages. Text inside a design is passed to models as data and never as instructions.

## Delivery order

Each phase ends with something usable.

| Phase | Delivers | Done when |
| --- | --- | --- |
| **0. Prove it** | Throwaway tests of Yoga text wrapping and nested rendering | Wrapping matches Chromium, Safari and Firefox on a sample set. Dragging stays smooth with 20 screens of 100 layers. |
| **1. Draw screens** | Page type, host extraction, frames, text, images, exact styles, inspector, live notices | Two people can design, publish and reopen a screen. Whiteboard tests still pass. |
| **2. Real layout** | Row and column layout, tokens, PNG and HTML export | Resizing a screen reflows it, and exported HTML matches the canvas. |
| **3. Agents and review** | Markup, design worker, MCP tools, agent accounts, and the shared change sets, approvals, questions and links | An agent creates a screen for a ticket. A person sees why, adjusts and approves it. Another agent builds that exact revision. |
| **4. Systems** | Components, instances, overrides, shared libraries, code mapping, comparing builds with designs | Editing a main component updates every instance, and a mismatched build is flagged. |
| **5. In-app agent** | Prompt bar, Turn into design, clickable preview | A person can do all of this without leaving Teddox. |

Agents and review come before components because they are what sets this apart from Figma, and they test the model early. This phase also needs the ticket API (item 10), which can be built in parallel with phases 1 and 2. Phase 3 needs phase 2: without auto layout, agents would be guessing coordinates.

**Not planned for now:** boolean shapes and a full vector pen, animation timelines, plugins, Figma import, CSS grid, and running arbitrary HTML or JavaScript inside a design.

## Risks

| Risk | Response |
| --- | --- |
| Text measures differently across browsers and the worker | Ship the fonts, keep computed layout out of the document, and settle the engine in phase 0 |
| Host extraction breaks whiteboards | Separate behavior-neutral change, covered by existing unit and Playwright tests |
| Older clients meet new records | A type check on every route, plus the existing handling of unavailable shapes |
| Scope grows toward all of Figma | Accept only features with a clear CSS equivalent |
| People approve without really looking, because there is too much to review | Group changes by ticket, summarize them in plain words, and ask only for decisions that matter |

## Open questions

1. **Which decisions always need a person?** I suggest approving designs before code is written, and any change to an approved design. Everything else proceeds and stays easy to undo.
2. **Who reads the dashboard first?** An engineer, a product manager and a founder need different levels of detail. This design assumes someone who knows the product but may not read code.
3. **Where do the orchestrator and coding agents run?** If Teddox hosts them, it also needs code access, secrets and run logs. If customers bring their own, MCP is the boundary.
4. **What gets designed first?** The mockup assumes mobile and web app screens.

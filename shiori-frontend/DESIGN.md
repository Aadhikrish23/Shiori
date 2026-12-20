# Shiori design direction

Mode: Operate. Shiori is a tool people sit in to triage mail (later, chat), not a page that sells anything.
Skills applied: `impeccable` (operate-mode rules, craft floor), `design-taste-frontend` (one system, plain copy, one
button style, hover answers the pointer; its marketing-page rules about heroes, photographs and sections do not apply to
an app shell), `frontend-design` (a decision per axis, no template defaults). The `impeccable init` interview could not
be run (no user to ask), so product truth comes from the brief and the spec; PRODUCT.md is not written.

## The feel, in one sentence

A quiet reading desk for your inboxes: dense, steady, and legible, where every message says whose mailbox it came from
and nothing on screen moves unless you did something.

The name is a bookmark (shiori). The one memorable device is a small bookmark ribbon that marks "you are here" (current
nav item, selected message). Everything else stays plain on purpose.

## Type

| Role | Family | Why |
|---|---|---|
| UI, body, data | Hanken Grotesk Variable (`@fontsource-variable/hanken-grotesk`) | Sturdy, slightly humanist sans with open apertures and good tabular figures at 13-14 px; not Inter, not the platform default. |
| Page and panel titles | Source Serif 4 Variable (`@fontsource-variable/source-serif-4`) | A text serif gives page titles the weight of a document heading and sets Shiori apart from the all-sans dashboard look. Used only for h1/h2 and the wordmark, never for labels, buttons or data. |

Fallbacks: `ui-sans-serif, system-ui, "Segoe UI", sans-serif` and `ui-serif, Georgia, serif`.
Numbers in tables, counts and times use `font-variant-numeric: tabular-nums`.

Root font size is 100% (the user's browser setting), so every size below scales with it. Scale (fixed rem, ratio about 1.15, no fluid type):

| Token | Size / line | Use |
|---|---|---|
| `text-xs` | 12 / 16 | meta, chips, timestamps (never below 12) |
| `text-sm` | 13 / 20 | dense rows, table cells, secondary text |
| `text-base` | 14 / 22 | default body and controls |
| `text-md` | 16 / 24 | lead text, dialog body |
| `text-lg` | 18 / 26 | panel titles (serif, 600) |
| `text-xl` | 22 / 30 | page titles (serif, 600) |
| `text-2xl` | 28 / 36 | auth and empty-state titles (serif, 600) |

Prose measure 65-75 ch; data runs wider. Headings use `text-wrap: balance`. Sentence case everywhere, no all-caps labels,
no eyebrow above a heading.

## Colour

Light is the default (`:root`), dark is `.dark` on `<html>`. Surfaces are a cool paper-grey, not cream, so the single
pine-teal accent stays the only hue in the chrome. Accent is for the primary action, focus, the current item and
selection only.

Contrast was computed with the WCAG 2.x relative-luminance formula. Text needs 4.5:1, UI boundaries and icons 3:1.

| Token | Light | Dark | Role |
|---|---|---|---|
| `--bg` | `#F3F4F7` | `#0F1216` | app background |
| `--card` (`--surface`) | `#FFFFFF` | `#171B21` | panels, inputs, dialogs |
| `--rail` | `#E8EAEF` | `#0B0D10` | sidebar and top bar |
| `--text` (`--ink`) | `#14171C` | `#E8EBEF` | primary text |
| `--muted` | `#4A5260` | `#A3ABB8` | secondary text |
| `--faint` | `#5F6775` | `#8A93A1` | meta text, placeholders |
| `--border` | `#D5D9E0` | `#2B323C` | decorative dividers between panels |
| `--border-strong` | `#7C8492` | `#6B7584` | input and control boundaries |
| `--accent` | `#0B6B62` | `#4CC2AE` | primary action, focus ring, current item |
| `--accent-ink` | `#FFFFFF` | `#06201C` | text on accent |
| `--accent-soft` | `#DDEFEC` | `#14312D` | selected row, quiet highlight |
| `--danger` | `#B42318` | `#F97066` | errors, destructive |
| `--warn` | `#8A5200` | `#F2B34B` | needs attention (needs reconnect) |
| `--ok` | `#17703D` | `#5CC98A` | success, connected |

Checked pairs (light / dark):

| Pair | Ratio light | Ratio dark | Need |
|---|---|---|---|
| text on bg | 16.3 | 15.7 | 4.5 |
| text on surface | 18.0 | 14.5 | 4.5 |
| text on rail | 14.9 | 16.3 | 4.5 |
| muted on bg / surface / rail | 7.2 / 7.9 / 6.5 | 8.1 / 7.5 / 8.4 | 4.5 |
| faint on bg / surface | 5.2 / 5.7 | 6.1 / 5.6 | 4.5 |
| accent on bg / surface | 5.8 / 6.4 | 8.6 / 7.9 | 4.5 (link text), 3 (UI) |
| accent-ink on accent (button label) | 6.4 | 7.8 | 4.5 |
| accent on accent-soft | 5.4 | 6.4 | 4.5 |
| border-strong on bg / surface | 3.4 / 3.8 | 4.0 / 3.7 | 3 |
| danger / warn / ok on surface | 6.6 / 6.4 / 6.1 | 6.2 / 9.3 / 8.4 | 4.5 |

`--border` is only a divider; it never carries meaning alone (a control always uses `--border-strong`).
Focus ring: 2 px `--accent` outline with 2 px offset (5.3-5.8:1 on bg and rail light, higher in dark), on `:focus-visible`.

## Spacing, radius, elevation

- Spacing: 4 px base. Steps 4, 8, 12, 16, 24, 32, 48, 64. Related items 8-12 px apart, groups 24 px, page sections 32-48 px;
  more space above a heading than below it. Rows are 40 px tall (36 px compact), controls 36 px (Button sm 32 px) from 768 px up. Below 768 px every control (Button of any size, Input, Select, icon buttons, nav links) is at least 44 px tall; an e2e test checks every button, link and field in the shell and the component gallery.
- Radius: 6 px controls and chips, 10 px panels and dialogs, full only for the status dot. One scale, no per-component radii.
- Elevation: borders, not shadows. Panels are `surface` + 1 px `--border` on `--bg`. Only things that float over the page
  (dialog, toast, menu) get a shadow: `0 8px 24px rgb(0 0 0 / .14)` plus the border. Nothing lifts or scales on hover.
- Layout: left rail 232 px at 768 px and up (current item shows the bookmark ribbon); under 768 px the rail becomes a top bar
  with a menu button that opens a drawer. Content max width 1120 px, left aligned, 24 px gutters (16 px on phones).
  Equal left and right edges everywhere.

## Motion

- Durations 120 ms (hover, press), 160 ms (disclosure, toast), 200-220 ms (dialog, drawer). Ease `cubic-bezier(0.2, 0.8, 0.2, 1)`.
- Only `transform` and `opacity` (plus colour changes on state). Nothing animates layout properties.
- Motion shows state: a dialog opening, a toast arriving, a skeleton waiting (slow opacity pulse), a button pressed (1 px down).
  There is no page-load choreography, no scroll-triggered reveal, no looping decoration.
- `prefers-reduced-motion: reduce` removes all transitions and animations (a global rule in `index.css`); the skeleton stays
  as a static tint and the spinner stops (an e2e test checks both).
- Theme switching has no animated transition.
- Checked, not just stated: `e2e/motion.spec.ts` walks every screen (signed out, dashboard, messages with drawer and process
  modal, labels with dialog, settings with schedule and remove dialog, gallery with toasts, the phone drawer) and fails on
  any transition outside 120-220 ms, on any property but colour, opacity and transform, on a different easing, on a
  looping animation other than the spinner and skeleton; under `prefers-reduced-motion` it fails on anything longer than
  0.01 ms. `e2e/a11y.spec.ts` checks text contrast (AA), one h1 and a focus ring on every Tab stop, in both themes.

## Voice (copy)

Plain, specific, calm. Say what happened and what to do next. The same action keeps the same name from button to toast.

- Sentence case. No exclamation marks, no emoji, no "oops", no apology, no "Welcome back!" greetings.
- Buttons are a verb and an object: "Connect Gmail", "Archive 12 messages", "Save schedule". Not "Submit", "OK", "Continue".
- Errors name the problem and the next step: "Gmail rejected the saved sign-in. Reconnect this mailbox to resume processing."
- Empty states teach: "No messages processed yet. Connect a mailbox, then run processing from Messages."
- Loading text says what is loading: "Loading mailboxes". No "Please wait...".
- Never call a person's mailbox "account": an account is the person, a connection is a mailbox or chat.

## Connection identity (per-mailbox chip)

Every connection (a mailbox now, a workspace or bot later) has a small stable chip so a merged list always says where a
message came from.

- Anatomy: provider icon (16 px lucide glyph; Gmail uses Mail, and later providers Send, Hash, Users, MessageCircle,
  MessageSquare) + the address as text. Compact variant: icon + first letter badge with the address in `title` and
  `aria-label`. The address is always in the accessible name.
- Colour: a fixed palette of eight ink/tint pairs (light and dark variants below). Where the account's connections are
  known, a connection takes the slot of its position in the list sorted by creation (`connectionColorIndexes`,
  `useConnectionColors`, passed as `ConnectionChip colorIndex`), so up to eight mailboxes are always distinct and the ninth
  wraps to the first. The same colour on every screen and device, because the backend lists connections oldest first.
  Removing a mailbox moves the colours of the ones created after it up by one. Where the order is not known the chip
  falls back to `PALETTE[hash(connectionId) % 8]`, stable but able to collide.
- Size: the default chip is 24 px (`sm`, for message rows); `size="md"` (28 px, 14 px text) is for the chip that heads a
  connection row in Settings.
- Never colour alone: the icon, the text of the address and a 1 px border carry identity; the tint only helps scanning.
  The eight inks are at least 5.3:1 on their tints in light and 7.3:1 in dark.
- A connection with `status: needs_reconnect` adds a warning icon and the words "Needs reconnect" (not just an orange dot).

| # | Light ink / tint | Dark ink / tint |
|---|---|---|
| 0 teal | `#0B6B62` / `#DDEFEC` | `#6ED6C3` / `#14312D` |
| 1 blue | `#1D4F91` / `#DEE9F8` | `#8DB8F0` / `#16283F` |
| 2 amber | `#8A4B00` / `#F8E8D2` | `#F0B26A` / `#3A2A12` |
| 3 plum | `#8B2F6B` / `#F6E0EE` | `#EFA0D2` / `#3D1D32` |
| 4 olive | `#4A5D12` / `#E8EFD3` | `#B9D56B` / `#2B3411` |
| 5 red | `#9A2A2A` / `#F8DEDE` | `#F29B9B` / `#3D1A1A` |
| 6 steel | `#3A5A78` / `#E1EBF3` | `#9CC0DD` / `#1A2C3A` |
| 7 green | `#2F6B3A` / `#DFF0E2` | `#8FD39B` / `#16301B` |

## Phone-first lists and one pattern per job

- **The list comes first on a phone.** On the Emails screen the first whole message must end inside the first 844 px
  screen at 390 px (an e2e test measures it). Anything that is about the list but not the list (the per-mailbox run strip,
  the mailbox filter, the three selects) sits behind two toggles, "Mailboxes" and "Filters", each showing what is chosen
  inside ("All", "1 of 3", "2 on") so a closed panel never hides the state of the list. From 640 px the panels are always
  open and the toggles do not exist. Controls that would be hidden are opened by the tests that use them.
- **One pill pattern for choosing mailboxes**, here and on the dashboard: a checkbox, then the label or chip, in a row that
  is 44 px tall on phones, one under another below 640 px (a wrapped row of pills becomes a staircase), side by side from
  640 px. "All mailboxes" and each mailbox use the same row; only the chosen one gets the accent border and tint.
- **A fixed grid where figures change.** Rows with a percentage or a count (the process window, the run strip) put the
  figure in its own column with `tabular-nums`, so it never wraps and never moves the label; the bar sits beneath.
- **Ghost buttons hang out of their container by their own padding** (`-ml-3` under text on phones, `-mr-3` at the right
  edge from 640 px), so the label lines up with the text and edges around it. `DismissButton` does this for every Notice;
  "Clear finished" does it by hand. A control that cannot be chosen shows why (an icon and a word) instead of an empty
  greyed checkbox, which has no contrast in the dark theme.
- **Actions follow the card's reading order on phones**: the mailbox, its facts, then what can be done, with the next step
  (Reconnect, filled) first. From 640 px they move up beside the heading. A destructive action that is offered but not the
  next step ("Remove", "Delete") is `danger-quiet`: text weight on wide screens (outline on hover and focus), outlined on
  phones, where there is no hover.
- **A hint is not repeated as an error.** When the rule printed under a field is the thing that was broken, the hint turns
  into the error in the same line (nothing is said twice and the button does not move). A label that applies to every row
  ("Apply in these mailboxes") is said once, above the rows.
- **One focus ring on a field**: the border turns accent (red if the field is invalid) and the outline sits flush against it,
  never a border and a ring side by side.
- **Screenshots of a dialog or a drawer are taken viewport-only** (`fullPage: false`), so they show what a person sees; a
  full-page capture of a fixed layer is not evidence of anything. The phone project runs at `deviceScaleFactor: 1`, because
  with 2 Chrome lays a sandboxed message frame out at half its size and any capture of the drawer looks clipped.

## Reply suggestion (message drawer)

"Reply" is an h3 section at the bottom of the message drawer, below the message body (read first, answer second), divided
from it by a 1 px `--border` rule, not a card. Under the heading one quiet line (max 62ch) says nothing is sent and what
leaves the browser: "Nothing is sent. The message text goes to the reply assistant when you press the button, and Shiori
keeps no copy."

- **Asking.** The Tone select (Neutral, Friendly, Formal, Brief) and one button share a row (stacked, full width, on phones).
  The button is primary until there is a suggestion; then "Suggest again" is secondary and "Save as draft in Gmail" takes the
  accent. While the assistant writes, the same button shows its own spinner and the label "Writing a reply", with a
  secondary "Cancel" beside it; the spinner is the only thing that moves and it stops under reduced motion.
- **The text.** A plain `<textarea dir="auto">` (never HTML, never linkified), labelled "Suggested reply (edit it before you
  use it)", with the `Textarea` rules of Field (border-strong, one focus ring, 10rem minimum, vertical resize). A hint under
  it names `[placeholders]` while any remain. Copy comes before Save so reading order equals Tab order; after a save the
  button reads "Update draft" with one line saying it replaces the saved draft, including edits made in Gmail.
- **Notices** (the shared `Notice`, inline, never a modal): failures are chosen by kind and step, never from the server's
  text, and are `urgent` (Try again and Dismiss, or Reconnect in Settings); "Replace your edits with a new suggestion?"
  with Replace (secondary) and Keep my edits (ghost); "Discard your edits?" ("These edits are not saved anywhere yet.") with
  Discard and Keep editing when Esc, the scrim or X would drop typed edits (Esc or the scrim again means Keep editing, and
  focus returns to the text); "Draft saved in Gmail. Nothing was sent." as an `ok` Notice with "Open draft in Gmail" as its
  action, plus "The saved draft differs from the text above." when the text was edited after the save. Questions land on a
  safe default (Keep my edits, Keep editing).
- **Status** goes to one always-present polite live region ("Writing a reply", "Reply ready", "Copied", "Draft saved"), not
  to a progress feed. Focus moves to the text when a suggestion arrives (only if the person has not already moved on), back
  to the generate button on Cancel and on Dismiss.
- No new motion, no emoji, no send action anywhere; every target is 44 px on phones. e2e/reply.spec.ts, a11y.spec.ts and
  motion.spec.ts cover the states in both themes and under reduced motion.

## Ban list

Gradient orbs and ambient blurred blobs; cursor glow or any pointer-following effect; particle fields; glassmorphism and
`backdrop-blur` cards; neon or coloured glows and halos; gradient text; animated gradient backgrounds; emoji or unicode
glyphs as icons (icons are `lucide-react`, one 1.75 stroke); generic hero copy ("Your inbox, finally under control", "AI
that understands context"); identical icon-heading-text card grids; hover lift or scale on cards; a global
`transition: all`; a coloured border-left above 1 px on cards or alerts; all-caps tracked labels; eyebrow labels above
headings; a modal where an inline notice will do.

## Components (shared/ui)

Button (primary, secondary, ghost, danger, danger-outline and danger-quiet for a destructive action that is offered but not the next step; sm/md; loading), DismissButton, Card/Panel (+ title slot), Badge (neutral, accent, ok, warn,
danger), Field (label, hint, error, `aria-describedby`) and Input/Select/Textarea (the same border and focus rules; the textarea is at least 10rem tall and resizes vertically only), ConnectionChip, EmptyState, Dialog (portal,
focus trap, Esc, `aria-modal`, returns focus), Spinner and Skeleton, Notice (inline) and Toast. Layout: AppShell with skip
link, Sidebar (rail), top bar, drawer under 768 px, theme toggle (Sun/Moon, `aria-label` states the action).

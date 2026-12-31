# Interface style guide

This guide applies to every part of the interface: settings, side panel, cards on web pages, area selection and anything added later. It describes the look, the design variables, the shared controls and the automatic checks. Read it before you write or change CSS or a component.

---

## 1. Look and accessibility

- **Look:** quiet, with neutral backgrounds and light frosted glass. Text and controls stay sharp. Only the surfaces made for it are translucent; never put text to read directly on a translucent color of your own.
- **Light and dark:** light (default), dark chosen by the user (`[data-theme='dark']`) and dark from the system (`@media (prefers-color-scheme: dark)`). Chrome 116 has no `light-dark()`, so write every dark rule for both dark cases.
- **Custom accent color:** users can choose any accent color in the settings. `applyAppearance()` then sets the `--ui-accent-{light,dark}-*` variables and `data-accent="custom"`. In both themes and on every background, text keeps a contrast of `>= 4.5:1` and focus rings `>= 3:1`.
- **Background tint (extension pages only):** the second color in the background of the settings and the side panel. It follows the accent color unless the user chooses one. `applyBackgroundTint()` sets `--ui-tint-{light,dark}` and `data-tint="custom"`. A color that would make secondary text hard to read is first moved toward the page background until the contrast is `>= 4.5:1`. Cards on web pages do not receive the tint.
- **Accessibility and system preferences:**
  - **Contrast:** `>= 4.5:1` for text and controls, `>= 3:1` for the keyboard focus ring. Colors behind text, such as `--accent-soft`, are opaque.
  - **Pointer or keyboard:** `.ui-controls[data-input-modality]` tells them apart. A click shows no focus ring; keyboard navigation shows `2px solid var(--focus)`. In a text field only Tab counts as navigation, because the other keys write and move the caret. Focus never changes a shadow: a drop-down list takes the focus itself while the wheel scrolls it.
  - **Reduced motion (`prefers-reduced-motion: reduce`):** all transitions become `0ms` or `none`.
  - **Reduced transparency (`prefers-reduced-transparency: reduce`):** all `--ui-glass-*` colors become opaque, with `backdrop-filter: none`.
  - **Forced colors (`forced-colors: active`):** all colors become system colors (`Canvas`, `CanvasText`, `ButtonText`, `Highlight`, `HighlightText`, `GrayText`), without shadows and glass.
- **Text size and density:** all font sizes scale with `--ui-font-scale` (`1`, or `1.25` for large text). The spacing variables `--ui-space-{sm,md,lg,xl}` scale with `--ui-spacing-scale` (`1`, or `0.75` for compact).

---

## 2. Design variables

Each variable is defined in one file only. Do not redefine it in other CSS.

### 2.1 Core palette (`apps/extension/src/ui/palette.css`)

Extension pages read the palette on `:root` and give it short names. Cards on web pages use `--ai-*` directly on the shadow `:host`.

| On web pages | On extension pages | Light | Dark | Use |
| --- | --- | --- | --- | --- |
| `--ai-bg` | `--surface` | `#ffffff` | `#161a24` | Main opaque background, also the fallback for reduced transparency |
| `--ai-fg` | `--text` | `#111827` | `#f2f5fa` | Main text |
| `--ai-muted` | `--muted` | `#525f75` | `#a5b0c2` | Secondary text, hints and icons |
| `--ai-border` | `--line` | `#dce1ea` | `#2e3545` | Borders and dividers |
| `--ai-inset` | `--inset` | `#f1f4f9` | `#1f2533` | Track of segmented controls, recessed areas, disabled inputs |
| `--ai-accent` | `--accent` | `#2563eb` | `#7aaeff` | Accent, selected text, switches that are on |
| `--ai-accent-hover` | `--accent-hover` | `#1d4ed8` | `#95bfff` | Accent on hover; accent text on a soft accent or recessed background |
| `--ai-on-accent` | `--on-accent` | `#ffffff` | `#0c1930` | Text and icons on solid accent |
| `--ai-accent-soft` | `--accent-soft` | `#ecf2fe` | `#21314f` | Opaque soft accent: selected navigation item, soft button, switch that is on, highlighted option |
| `--ai-accent-line` | `--accent-line` | `#bfd4fc` | `#4d6fa6` | Border of soft buttons, notices and accents |
| `--ai-danger` | `--danger` | `#a32a35` | `#ff9fa5` | Deleting and stopping everywhere; errors in the settings and the side panel |
| `--ai-focus` | `--focus` | `var(--ai-accent)` | `var(--ai-accent)` | Keyboard focus ring |

The palette also has the backgrounds of buttons under the pointer and pressed: `--ai-btn-*`, `--ai-link-*`, `--ai-soft-*` and `--ai-danger-*`, each with `-hover` and `-active`. Only the shared button styles use the last three.

### 2.2 More colors and glass for extension pages (`apps/extension/src/features/translation/surface.css`)

| Variable | Light | Dark | Use |
| --- | --- | --- | --- |
| `--bg` | `#edf1f8` | `#10131a` | Default page background |
| `--ui-glass-surface` | `rgba(255, 255, 255, .74)` | `rgba(24, 30, 44, .68)` | Group card (`.ui-card`) |
| `--ui-glass-sidebar` | `rgba(255, 255, 255, .56)` | `rgba(18, 23, 35, .58)` | Navigation sidebar |
| `--ui-glass-topbar` | `rgba(255, 255, 255, .68)` | `rgba(20, 25, 37, .70)` | Top and bottom bars |
| `--ui-glass-border` | `rgba(15, 23, 42, .08)` | `rgba(255, 255, 255, .11)` | Soft border of glass surfaces |
| `--ui-glass-divider` | `rgba(15, 23, 42, .068)` | `rgba(255, 255, 255, .075)` | Thin divider between sections |
| `--ui-glass-subtle` | `rgba(15, 23, 42, .048)` | `rgba(255, 255, 255, .055)` | Secondary pills and faint backgrounds |
| `--ui-glass-blur-card` | `blur(16px) saturate(150%)` | `blur(16px) saturate(150%)` | Glass filter on extension pages |
| `--ui-ambient-bg` | Glows of accent 10%/8% and tint 28%/20% over `--canvas-top → --canvas-bottom` | Glows of accent 18%/12% and tint 12% over `--canvas-top → --canvas-bottom` | Full background behind cards, for example in the settings |
| `--ui-glass-seamless` | Glows at the top of accent 10% and tint 24% over `--mist-*`, reaching `--surface` only at the bottom | Glows at the top of accent 16% and tint 11% over `--mist-*`, reaching `--surface` only at the bottom | Background of the whole side panel. It runs through the dividers into the reading area without a visible edge. All stops and glows are percentages, so it fits any height |

These two backgrounds are built only from the variables below. `:root[data-tint]` changes these and nothing else. Do not write a whole background elsewhere, or the fallbacks for reduced transparency and forced colors stop working.

| Variable | Light | Dark | With a custom tint |
| --- | --- | --- | --- |
| `--tint` / `--tint-soft` | `#93c5fd` / `#a5c4fc` | `#38bdf8` / not used | `--ui-tint-light` or `--ui-tint-dark` |
| `--canvas-top` / `--canvas-bottom` | `#eef2f9` / `#e7edf6` | `#111622` / `#0b0f17` | Neutral; in light mode mixed with 5% / 7% tint |
| `--mist-top` / `--mist-middle` / `--mist-low` | `#eaf0fa` / `#f0f5fc` / `#f8fafe` | `#101521` / `#131823` / not used | Neutral; in light mode mixed with 7% / 4% / 2% tint |

### 2.3 Sizes, shadows, motion and glass for cards (`apps/extension/src/ui/tokens.css`)

`ui/card.css` and `features/translation/surface.css` import this file. It is part of the scripts that run in web pages, so keep it small.

- **Corner radius:**
  - `--ui-radius-xs: 4px`: keys (`<kbd>`), inline code (`<code>`), focus ring of inline links
  - `--ui-radius-sm: 6px`: selected segment, icon buttons (`.icon-button` / `.ai-btn--icon`), badges (`.badge`), menu options, compact buttons
  - `--ui-radius-md: 8px`: buttons, inputs, text areas, select triggers and lists, segmented tracks, notices, navigation items
  - `--ui-radius-lg: 12px`: group cards (`.ui-card`), workspace cards, dialogs
  - `--ui-radius-xl: 14px`: cards on web pages for selected text and recognized areas (`.ai-card`)
  - `--ui-radius-pill: 9999px`: switches, status pills, floating hints
- **Fixed spacing (steps of 4px):** `--ui-space-0-5` (2px), `--ui-space-1` (4px), `--ui-space-1-5` (6px), `--ui-space-2` (8px), `--ui-space-2-5` (10px), `--ui-space-3` (12px), `--ui-space-4` (16px), `--ui-space-5` (20px), `--ui-space-6` (24px).
- **Spacing that follows the density (`--ui-spacing-scale`):** `--ui-space-sm` (8px), `--ui-space-md` (12px), `--ui-space-lg` (16px), `--ui-space-xl` (24px).
- **Font size (follows `--ui-font-scale`):** `--ui-text-xs` (11px), `--ui-text-sm` (12px), `--ui-text-base` (13px), `--ui-text-md` (14px), `--ui-text-lg` (16px), `--ui-text-xl` (20px), `--ui-text-2xl` (24px).
- **Font weight and family:** `--ui-weight-regular` (400), `--ui-weight-medium` (500), `--ui-weight-semibold` (600); `--ui-font-sans`, `--ui-font-mono`.
- **Shadows:**
  - `--ui-shadow-sm`: selected segment and the knob of a switch
  - `--ui-shadow-card`: group cards, with a `1px inset` highlight at the top
  - `--ui-shadow-popover`: select lists, floating layers in the workspace, dialogs and the word lookup card
  - `--ui-shadow-float`: cards on web pages, two soft layers with a highlight at the top
  - `--ui-shadow-drag`: a card while it is dragged
- **Motion:** `--ui-motion-fast` (`130ms ease`), `--ui-motion-spring` (`180ms cubic-bezier(.2, .8, .2, 1)`).
- **Scrollbars:** one rule for `*` gives every scrolling area a thin scrollbar in `--ui-scrollbar`, a gray with `>= 3:1` on pages and on cards at the default opacity, with no track. Do not style the scrollbar of a single area. An element with `all: initial` that scrolls has to repeat both properties, as `.ai-word-popup` does. Chrome 116 to 120 keep the scrollbars of the browser: do not add `::-webkit-scrollbar`, which makes them always visible on a Mac.
- **Glass for cards and lists:**
  - `--ui-glass-float` (light `rgba(255, 255, 255, .88)`, dark `rgba(20, 25, 36, .88)`): main surface of cards and of the button next to a selection. The opacity is the same in both themes. For the cards users can change it in the settings from 70% to 100%: `applyAppearance()` then sets `--ui-card-opacity`. Menus, small panels and the button next to a selection keep theirs.
    - The background also has to cover the area under the translucent border. Do not write `background-clip: padding-box`: the web page would shine through as a white ring.
    - At the default opacity, secondary text and action buttons keep `>= 4.5:1` even with a dark card on a white page and a light card on a black page. At the lowest one the main text still does, and the settings say that gray text can be hard to read. `tokens.test.ts` checks this.
    - Faint backgrounds, dividers and recessed blocks on it are pure white or black with opacity, not blue-gray.
  - `--ui-glass-popover` (light `rgba(255, 255, 255, .94)`, dark `rgba(24, 30, 43, .94)`): menus and small panels on top of card or form text, so that the text below does not show through.
  - `--ui-glass-blur-float` (`blur(18px) saturate(180%)`): the filter for both.

---

## 3. Shared controls and layout

All controls and icons are in `apps/extension/src/ui/`. Do not write a native `<select>`, `<svg>` or `<input type="range">` in feature components.

### 3.1 React controls

| Control | Path | Use |
| --- | --- | --- |
| `PageSelect` | `src/ui/page-controls/PageSelect.tsx` | **Extension pages only** (settings, side panel). Every dropdown with one choice. The selected text keeps weight `400`; the list has the glass background and `--ui-shadow-popover` |
| `FilePicker` | `src/ui/page-controls/FilePicker.tsx` | **Extension pages only**. Choosing local files, for example to import |
| `ColorPicker` | `src/ui/page-controls/ColorPicker.tsx` | **Extension pages only**. Color area, hue slider, value input and screen picker, in place of `<input type="color">`. It handles one color; presets, segments and the panel around it are in `features/appearance/ThemeColorField.tsx` |
| `SegmentedControl` | `src/ui/SegmentedControl.tsx` | 2–4 exclusive options, such as theme, density or result format. Works with the keyboard like native radio buttons |
| `CheckboxSwitch` | `src/ui/CheckboxSwitch.tsx` | On or off (`40px × 22px` with an 18px knob). A native checkbox underneath |
| `<input type="checkbox">` | `src/ui/controls.css` | Choosing items from a list or parts of a file, always inside its `<label>`. The look comes from `.ui-controls`; do not go back to the look of the browser, whose right border is thicker at some zoom levels |
| `RangeSlider` | `src/ui/RangeSlider.tsx` | A number in a range, such as the reading speed. Shows the value in an `<output>` and supports forced colors |
| `CardMenu` | `src/ui/CardMenu.tsx` | Menus in the title bar of cards on web pages (target language, action), without Radix |
| Icons | `src/ui/icons.tsx` | Line icons, `16×16` with `strokeWidth="1.5"`. Add a missing icon here first. Icons used only in the settings go into `nav-icons.tsx`, so that the shared scripts do not grow |

#### Invalid fields

For problems found when saving, use `useFieldIssue(field)` ([field-issue.tsx](../features/settings/field-issue.tsx)). Spread `mark` on the input, point `aria-describedby` to `noteId`, and put `note` below the input. The red border comes from `[aria-invalid='true']` in `controls.css` and the text uses `.field-error`; do not write another border color. When you add a settings field, put the text for missing content into the `issue.*` messages. Never show the original zod message.

### 3.2 Buttons (`src/ui/buttons.css`, `src/ui/buttons.tsx`)

**Choose by purpose.** The same purpose has the same look everywhere: on extension pages, on cards over web pages and in the small word card. If no purpose fits, extend this table first; do not write a new look in a feature.

| Purpose | On extension pages (`.ui-controls`) | On cards (`.ai-btn`) | Look |
| --- | --- | --- | --- |
| Save a word, star a record | `<SaveButton saved>` | `<SaveButton saved>` | Star. When saved: filled, `--ai-accent`, no background |
| Read text aloud | `<SpeakButton speaking>` | `<SpeakButton speaking>` | Speaker. While reading: stop icon on `--ai-accent-soft` |
| Main action of an area, only one | `primary` | `ai-btn--primary` | Solid accent |
| Ordinary action | no class | – | Border |
| Recommended or restoring action, such as "Retry" for a result | `soft` | `soft` | `--ai-accent-soft` with a border in `--ai-accent-line` |
| Action beside text that reads like a link, such as "Look up" or "Change image" | `accent small` | `accent small` | Accent text without a border |
| Link inside a sentence | `link` (an address: `<a class="text-link">`) | – | Underlined, as large as the sentence |
| Tool in a toolbar or a list | `quiet` | no class | Secondary text without a border |
| Switch that is on, such as a pinned card | `quiet` with `aria-pressed` | `aria-pressed` | `--ai-accent-soft` |
| Delete, clear or stop | `quiet danger` | `danger` | `--ai-danger` without a border |
| Confirm deleting, after the first click | `danger` | – | `--ai-danger` with a border, and the same icon as the first button if it has one |
| Icon without text | `quiet icon-button` | `ai-btn--icon` | `28px × 28px`, radius `6px`; needs `aria-label` and `title` |

In the word card (`.ai-word-popup`) every button is an icon button unless it has `accent small`. Plain DOM modules cannot use the React components. They set the same classes (`save-button`, `speak-button`) with `aria-pressed`, and take the icons from `src/ui/icon-paths.ts`.

**Size is separate from color.** There are two sizes, and both grow with `--ui-font-scale`:

| Size | Height and text | Use |
| --- | --- | --- |
| Standard | `32px`, `13px` | Forms, dialogs and main actions |
| Small (`small`) | `28px`, `12px` | Toolbars, actions in a list, notices, the bar for a selection |

`small` works with every color. Do not write `height`, `min-height` or `font-size` for a button in a feature. Drop-downs, tabs, navigation, list rows and handles are not buttons in this sense and keep their own size, with a reason in the CSS.

### 3.3 Group cards (`src/ui/controls.css`)

Inside `.ui-controls`, use these classes instead of writing borders, corners and glass again:

```html
<section class="ui-group">
    <h3 class="ui-group-label">Group title</h3>
    <div class="ui-card">
        <div class="ui-card-row">...</div>
        <div class="ui-card-row">...</div>
    </div>
</section>
```

- `.ui-group`: title above card (`gap: var(--ui-space-2)`).
- `.ui-group-head`: a title row with `.ui-group-label` on the left and buttons or a status on the right (`display: flex; align-items: center; justify-content: space-between; gap: var(--ui-space-2); padding-inline: var(--ui-space-1);`).
- `.ui-group-label`: small group title (`11px`, weight `600`, `--muted`).
- `.ui-card`: the glass surface (`--ui-glass-surface` with `--ui-glass-blur-card`, `1px solid var(--ui-glass-border)`, `--ui-radius-lg`, `--ui-shadow-card`). It has no `overflow: hidden`, which would cut off focus rings, and supports reduced transparency and forced colors.
- `.ui-card-padded`: adds the standard padding (`padding: var(--ui-space-lg) var(--ui-space-4)`) for forms, lists and free content.
- `.ui-card-row`: a horizontal row. Rows are separated by `1px solid var(--ui-glass-divider)` automatically.

---

## 4. Adding a page or feature

1. **Import the base styles.**
   - Extension page (settings, side panel or a new page): import `src/features/translation/surface.css`, `src/ui/controls.css` and `src/ui/page-controls/page-controls.css` in this order. Put `.ui-controls` on the root element and connect `src/ui/input-modality.ts` to it.
   - Card on a web page (shadow DOM): import `src/ui/card.css`, which includes `palette.css`, `tokens.css` and `buttons.css`. **Do not** bring `page-controls` or Radix into content scripts; the boundary and size checks fail.
2. **Write the styles.** Colors come only from `palette.css` and `surface.css`; corner radius, spacing, font size, shadow and motion only from the `var(--ui-*)` variables in `tokens.css`.
3. **Use the shared controls.** Buttons by purpose from section 3.2, `PageSelect` for dropdowns (`CardMenu` on web pages), `SegmentedControl` for a few options, `CheckboxSwitch` for on and off, `RangeSlider` for ranges, `FilePicker` for files, and icons imported by name from `src/ui/icons.tsx`.
4. **Check all states.** Light and dark, English and Chinese, wide and narrow (360px), large text (125%), compact density and forced colors. Look at contrast, focus rings and horizontal overflow.

---

## 5. Automatic checks and exceptions

`pnpm check:boundaries` and ESLint check the following:

1. **CSS (`scripts/check-ui-style.mjs`)** in `apps/extension/src/**/*.css` and `apps/extension/entrypoints/**/*.css`, except `palette.css`, `tokens.css` and `trigger.css`, the small style of the button next to a selection:
   - `--ui-radius-*`, `--ui-space-*`, `--ui-text-*`, `--ui-weight-*`, `--ui-shadow-*`, `--ui-motion-*`, `--ui-glass-*` and `--ui-ambient-bg` are not redefined outside `tokens.css` and `surface.css`.
   - `border-radius` is `var(--ui-radius-*)`, `0`, `50%` or `inherit`, or several of them.
   - `box-shadow` is `var(--ui-shadow-*)`, `none` or `inherit`.
   - `gap` / `row-gap` / `column-gap` is `var(--ui-space-*)`, `0` or `var(--reading-tools-gap)`.
   - `font-size` is `var(--ui-text-*)`, `inherit` or relative in `em`, for Markdown and inline text.
   - `transition` contains no fixed times (`ms` / `s`). Use `var(--ui-motion-*)`, `var(--btn-transition)` or `none`.
   - Outside `src/ui/`, no rule for a button sets its height or font size, sets the color of a pressed button, or uses `--ai-link-*`, `--ai-soft-*` or `--ai-danger-*` backgrounds. The check knows a button by its tag, by `.ai-btn` and by the classes that TSX puts on buttons.
2. **TSX (`eslint.config.mjs`):** no `<select>`, `<svg>`, `<input type="range">`, `<StarIcon>` or `<SpeakerIcon>` outside `apps/extension/src/ui/`.
3. **Real pages (`e2e/tests/button-consistency.spec.ts`):** the same purpose has the same colors in the side panel, the settings and the cards, and every visible button there has one of the two sizes. Add new places to this test.

### Exceptions

Only for a shape or mask that is not a general style, such as the `200vmax` dark overlay around a selected area or the halo of a slider. Add a comment with the **specific reason** on the same line or the line above:

```css
.region-box {
    box-shadow: 0 0 0 200vmax #0f172a59; /* ui-style-allow: fullscreen crop dimming backdrop */
}
```

The check rejects `/* ui-style-allow */` and `/* ui-style-allow: */` without a reason.

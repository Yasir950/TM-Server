# Workchime Design, Typography and Color Proposal

Prepared: December 21, 2026
Prepared for: Romane Robb (Robb Consulting Group Corporation) to forward to Muhammad Yasir Abbas and the Workchime team
Status: Proposal only. Nothing in this document has been applied to the live product.

## 1. Current-state audit

### Evidence used

- Live marketing homepage fetched December 21, 2026 (workchime.app): full page copy, section structure and image assets read directly.
- Live pricing page fetched December 21, 2026 (workchime.app/pricing).
- Live app entry point fetched December 21, 2026 (app.workchime.app): serves the Workchime name and an animated app icon (AppIconAnimated.svg). The signed-in screens sit behind login and are listed as NOT INSPECTED below.
- Logo files taken unaltered from workchime.app on December 20, 2026 and stored at ~/workspace/robbvc-portfolio-workchime-2026-12-20/ (workchime-Logo.svg, workchime-AppIcon.svg). The SVG source was read directly, so the hex values below are exact, not estimated from a screenshot.
- Prior test records: ~/workspace/workchime-retest-2026-12-21/REPORT.md and the December 19 to 21 in-app re-test notes (mention rendering, sidebar behaviour, plan card).

### NOT INSPECTED

- The served CSS files and computed styles of workchime.app and app.workchime.app could not be read in this pass, so the exact font-family declarations and the full CSS color list of the live build are NOT INSPECTED. No named webfont was found in any fetched page content or in the logo assets, and no font is named anywhere in the prior test records. The working conclusion, stated as unverified, is that the product currently renders in a default system sans stack with no chosen brand typeface. Yasir's team can confirm this in one minute by reading the font-family value in their main CSS file.
- Signed-in app screens (channel view, DMs, canvas, Admin) were not re-opened for this proposal. In-app observations below come from the December 19 to 21 test records, which are dated and named as their source.

### Logo and brand marks (exact, from the live SVG source)

- App icon: a rounded-square tile filled with a diagonal linear gradient, with a white letter W cut into it and a small bell silhouette sitting in the centre of the W.
- Gradient stops, exact: #00C4ED (cyan, top left) to #0678F5 at 48 percent (bright blue) to #1008D9 (deep blue, bottom right).
- Wordmark: the word "Workchime" in a heavy geometric sans, sentence case, solid fill #0B105F (very dark navy). Contrast of #0B105F on white is 16.75 to 1.
- The marketing homepage uses AppIcon.svg as its main product image asset; the app uses an animated version of the same icon.
- Note: on December 15, 2026 Romane directed that the Workchime icon be one simple bell icon, done cleanly, after rejecting W-and-bell puzzle concepts. The live mark is still the W-with-bell icon above. No final logo decision is recorded. Section 6 below handles this.

### Colors actually in use (verified)

- Brand gradient: #00C4ED, #0678F5, #1008D9 (logo SVG, exact).
- Wordmark navy: #0B105F (logo SVG, exact).
- Mentions inside the app render as a blue pill on the message text (observed live in the December 21 re-test, item 10: the mention rendered as a blue pill showing the mentioned user's handle). The exact hex of that pill is NOT INSPECTED.
- No other hex values can be honestly listed for the current build, because the served CSS was not readable in this pass. Any fuller list would be invented, so it is not given.

### Layout character

Marketing homepage (read in full, December 21):

- Structure: hero with headline "The place your team actually works" and a product mock of a channel (#launch-q4) showing messages, reactions and a deploy bot card; then "Why Workchime" with four feature blocks (Projects and tasks, Channels for every team, Meet in one click, Docs that live with the chat); a Projects section with a board mock (columns To do, In progress, In review, Done); an IT and controls section (workspaces, roles, SCIM, retention, DLP, audit log); an "Everywhere you work" section; a Reviews section; and a closing call to action ("Bring your team together on Workchime").
- Pricing page: three plan cards (Free, Pro marked Recommended, Enterprise), a Monthly and Yearly toggle, a full comparison table and an FAQ. Pro is $1 per user per month or $10 per year, consistent across the page, the FAQ and the Terms page.
- What looks unfinished or generic:
  1. The Reviews section is an empty state ("Be the first to tell others how your team works together") sitting in the middle of a marketing page, which reads as unfinished to a buyer.
  2. The hero product mock still contains fictional sample content ("Beta signups crossed 1,200 overnight"). It is clearly a product illustration, but a first-time visitor can read it as a traction claim.
  3. The page leans on stock SaaS section patterns (hero, four features, board mock, IT checklist, devices, reviews, closing CTA) with no distinctive visual system of its own: no named typeface, no published palette beyond the logo gradient, and no recurring design motif drawn from the bell or the chime idea.
  4. The strongest brand asset the company owns, the cyan-to-deep-blue gradient, appears in the logo and then largely disappears from the story of the page. The product has no recognisable color identity beyond "blue".

App UI (from the December 19 to 21 test records):

- Standard team-chat layout: workspace sidebar with channels (for example #general, #pluto-tests), a message list, a composer with a Mention button, threads, an Activity view that collects mentions, a Members screen, task boards with IDs (for example PLT-1), and an Admin area with a Plan card.
- Known design-relevant findings from testing: the canvas renders saved text as raw Markdown in one block (a formatting and typography failure a user sees immediately), in-app Search returned stale results during testing, and the message delete control was hard to find until the team documented where it lives. None of these are color problems; they are consistency and polish problems, which is what a design system fixes.

### Existing brand direction on file

- No Workchime brand guideline, palette document or type specification exists in the workspace. The only brand decisions on record are the December 15 direction for a simple bell icon (not adopted on the live site) and the live logo itself. This proposal is therefore the first written design direction for Workchime, and it deliberately builds on the live logo's colors instead of replacing them.

## 2. Recommended design direction

Calm, confident and clean: a deep navy and bright blue product that feels quiet and organised at 9 in the morning and still looks sharp in a sales screenshot. Workchime wins against Slack on price and simplicity, so the design should say "the calmer, clearer way your team talks" rather than copying Slack's purple playfulness or Microsoft Teams' corporate grey. The system below keeps the existing logo gradient as the brand signature, promotes its middle blue to the working primary color, sets the wordmark navy as the sidebar and ink color so the product and the logo finally match, and uses one highly legible typeface (Inter) everywhere so a small team can ship it fast and keep it consistent.

## 3. Typography

### Families

- Primary family for everything (UI, messages, marketing): Inter, from Google Fonts, self-hosted or loaded from Google Fonts CDN.
- Display and headings: Inter, same family, heavier weights. One family keeps the product coherent and the implementation simple.
- Monospace (task IDs, code, timestamps in tables): "JetBrains Mono" from Google Fonts, or the system mono stack below.
- Fallback stack for Inter, in order: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif.
- Fallback stack for mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace.

### Weights to load

- Inter 400 (regular: body and messages)
- Inter 500 (medium: sidebar items, labels, secondary headings)
- Inter 600 (semibold: headings, buttons, channel names when active)
- Inter 700 (bold: page titles, hero headline, unread items)
- Inter 800 (extra bold: marketing hero only)
- Do not load 100 to 300 or 900. Five weights are enough and keep page weight down.

### Type scale

Marketing site:

- Hero headline: 40 px / 48 px line-height, weight 700, letter-spacing -0.02 em (32 px / 40 px on mobile)
- H1 (page titles): 32 px / 40 px, weight 700, letter-spacing -0.015 em
- H2 (section titles): 24 px / 32 px, weight 700
- H3 (card and feature titles): 20 px / 28 px, weight 600
- Body: 16 px / 26 px, weight 400
- Small body and captions: 13 px / 20 px, weight 400
- Overline labels (for example "Why Workchime"): 12 px / 16 px, weight 600, uppercase, letter-spacing 0.08 em

App UI:

- Message text: 15 px / 22 px, weight 400
- Message sender name: 15 px / 20 px, weight 700
- Composer input: 15 px / 22 px, weight 400
- Sidebar workspace name: 16 px / 22 px, weight 700
- Sidebar channel and DM names: 15 px / 20 px, weight 500; unread items weight 700
- Sidebar section labels (Channels, Direct messages): 12 px / 16 px, weight 600, uppercase, letter-spacing 0.06 em
- Screen titles (channel header, Admin pages): 18 px / 26 px, weight 700
- Buttons: 14 px / 20 px, weight 600
- Badges, counts and timestamps: 12 px / 16 px, weight 500
- Task IDs and code (for example PLT-1): JetBrains Mono, 12.5 px / 18 px, weight 500

Rules:

- Never set body or message text below 13 px.
- Line-height never below 1.35 times the font size for reading text.
- Headings always in the text primary color (Section 4), never in the gradient. The gradient is for the logo and small accents only.

## 4. Color palette

All values are hex. Contrast ratios were computed with the WCAG relative luminance formula and are stated where text sits on a background.

### Brand

- Brand blue (primary identity color, the logo gradient's middle stop): #0678F5
- Brand cyan (gradient start, accents and highlights only): #00C4ED
- Brand deep blue (gradient end, accents only): #1008D9
- Brand navy (wordmark color, sidebar background, ink accents): #0B105F
- Brand gradient, logo and hero accents only, never behind text: linear, #00C4ED to #0678F5 (48 percent) to #1008D9

### Light mode

- Primary button background: #0563CE (white text on it: 5.70 to 1, passes WCAG AA for normal text)
- Primary button hover: #044FA6 (white text: 7.85 to 1)
- Primary button pressed: #044FA6 with a 1 px inset shadow, same values as hover
- Brand blue #0678F5 is used for icons, active indicators, links' hover state, large graphics and the logo. Note: white text on #0678F5 is 4.19 to 1, which fails AA for normal text, so #0678F5 must not carry white text at body sizes. That is why the button color is the darker #0563CE.
- Links: #0563CE (5.70 to 1 on white), underline on hover
- Accent (secondary highlights, selected states, focus ring): #0678F5; focus ring is a 2 px outline in #0678F5 with a 2 px offset
- Page background: #F8FAFC
- Surface (cards, message area, modals): #FFFFFF
- Surface muted (hover rows, code blocks, wells): #EEF2F7
- Border: #D9E1EC; strong border (inputs): #B6C2D2
- Text primary: #0F172A (17.85 to 1 on white, 17.06 to 1 on #F8FAFC)
- Text secondary: #475569 (7.58 to 1 on white)
- Text muted (timestamps, placeholders): #64748B (4.76 to 1 on white, 4.55 to 1 on #F8FAFC; use only at 12 px and above, never for essential content)
- Success: #15803D (5.02 to 1 on white)
- Warning: #B45309 (5.02 to 1 on white)
- Error: #DC2626 (4.83 to 1 on white; white text on #DC2626 is also 4.83 to 1, used for unread badges)
- Info: #0563CE
- Presence, online: #16A34A; away: #D97706; do not disturb: #DC2626; offline: #94A3B8

### Dark mode

- Page background: #0B1220
- Surface: #111A2E
- Surface elevated (modals, menus, hover rows): #1A2745
- Border: #26334D
- Text primary: #F1F5F9 (17.09 to 1 on #0B1220)
- Text secondary: #A8B3C7 (8.86 to 1 on #0B1220, 8.21 to 1 on #111A2E)
- Primary (links, active indicators, icons): #4D9FFF (6.88 to 1 on #0B1220)
- Primary button background: #4D9FFF with text #06182E (6.55 to 1)
- Primary button hover: #6FB1FF with text #06182E
- Accent cyan: #38D6F5
- Success: #4ADE80 (10.74 to 1 on #0B1220)
- Warning: #FBBF24 (11.22 to 1 on #0B1220)
- Error: #F87171 (6.77 to 1 on #0B1220)
- Sidebar in dark mode: #080C3A background (a darkened brand navy), white primary text, #C7CBF0 secondary text

### Sidebar (both modes)

- The sidebar uses the brand navy so the app frame matches the wordmark: background #0B105F in light mode, #080C3A in dark mode.
- Primary sidebar text: #FFFFFF (16.75 to 1 on #0B105F)
- Secondary sidebar text (section labels, inactive metadata): #C7CBF0 (10.55 to 1 on #0B105F)
- Sidebar item hover: white at 8 percent opacity over the navy
- Active channel: white at 14 percent opacity over the navy, text #FFFFFF weight 600, with a 3 px brand cyan (#00C4ED) bar at the left edge (cyan on the navy is 8.07 to 1)
- Unread badge in the sidebar: #DC2626 background, #FFFFFF text (4.83 to 1)

## 5. Component notes

Sidebar:

- Navy background as above, width 260 px on desktop. Workspace name at the top in Inter 700, 16 px, white, next to the app icon at 28 px.
- Section labels (Channels, Direct messages) in the overline style, color #C7CBF0.
- Channel rows 32 px tall, hash and lock icons in #C7CBF0, names in Inter 500 white; unread channels switch to weight 700 with a white dot or count badge at the right.

Channel list and message area:

- Message area on surface white (#FFFFFF) in light mode, #111A2E in dark mode, against the #F8FAFC page background so the conversation panel reads as one clean sheet.
- Sender names Inter 700 in text primary; timestamps Inter 500, 12 px, text muted.
- Date dividers: a centred pill on surface muted (#EEF2F7) with text secondary, 12 px weight 600.
- Hover on a message reveals the actions toolbar (react, reply in thread, more actions) on a white surface with the standard border. The Delete action lives in that More actions menu; give the toolbar a visible border and shadow so users can find it, since testers missed the delete control entirely in the current build.
- The canvas must render Markdown properly (headings at the H3 values above, real checkboxes, paragraph spacing at the body line-height). Raw unformatted Markdown text is a release-blocking defect, not a style choice.

Composer:

- One bordered box, border #B6C2D2, radius 10 px, surface white, with the input at 15 px / 22 px. Focus state: border #0563CE plus the focus ring.
- Placeholder text in text muted (#64748B): "Message #channel-name".
- Send button: primary button colors, Inter 600, 14 px. Attach, emoji and Mention buttons in text secondary, primary blue on hover.

Buttons:

- Primary: background #0563CE, white text, radius 8 px, padding 8 px 16 px, Inter 600 14 px. Hover #044FA6. Disabled: background #B6C2D2, text #475569.
- Secondary: white background, 1 px border #B6C2D2, text #0F172A. Hover background #EEF2F7.
- Danger: background #DC2626, white text. Used for delete and revoke only.
- Every button keeps a visible focus ring (Section 4) for keyboard users.

Badges and mentions:

- Mention of another user in a message: pill background #E7F0FE, text #0456B8 (6.04 to 1), radius 4 px, padding 0 4 px, weight 500.
- Mention of you: pill background #FEF3C7, text #92400E, so your own mentions stand out in a long channel; the Activity view uses the same pill.
- Unread count badges: #DC2626 background, white text, 12 px weight 600, minimum width 18 px, fully rounded.
- Plan and role badges (Pro, Admin, APP): surface muted background, text secondary, 11 px weight 600 uppercase.

Marketing homepage hero:

- Keep the current headline and structure. Set the headline at the hero values in Section 3, in text primary #0F172A, on the page background #F8FAFC.
- Primary call to action uses the primary button style; the secondary action ("See pricing") uses the secondary button style.
- Use the brand gradient in exactly two places: the app icon, and one thin accent (for example the underline of one headline word or the top border of the product mock). Do not set text on the gradient and do not use it as a section background.
- Product mock: rebuild the channel screenshot using the real palette and Inter so the marketing page and the product finally look like the same company, and replace the fictional "1,200 signups" line with neutral sample content that cannot be read as a traction claim.
- Reviews section: until real, named reviews exist, replace the empty state on the marketing page with the closing call to action. An empty reviews block reads as unfinished. The empty state is fine inside the product; it is not fine in the sales story.

## 6. Logo and wordmark note

- Keep: the gradient. The #00C4ED to #0678F5 to #1008D9 diagonal is the most distinctive asset Workchime owns, and this whole palette is built from it, so changing the logo colors now would waste the one piece of brand equity the product has.
- Keep: the wordmark letterforms and the #0B105F navy. The proposal promotes that exact navy to the sidebar and ink color, which ties the logo to the product for the first time.
- Decide: the icon. The live icon is a W with a small bell inside it. On December 15, 2026 Romane directed one simple bell icon, done cleanly. Recommendation: adopt the simple bell as the app icon at small sizes (16 to 32 px, where the W-and-bell detail turns to mush), keep the current W mark as the full logo lockup beside the wordmark, and use the bell alone as the favicon and the phone home-screen icon. One decision from Romane settles this; the design system works either way.
- Adjust: export the logo as SVG with the gradient defined once, plus PNG exports at 512, 192, 180, 32 and 16 px, in three lockups (icon only, icon plus wordmark on white, icon plus wordmark in white for navy backgrounds). The wordmark in white on #0B105F is 16.75 to 1, so the reversed lockup is safe.
- Never: stretch the gradient mark, place the full-color icon on a busy background, or redraw the bell by hand in a different style.

## 7. Implementation checklist for Yasir's team

In this order:

1. Add Inter (400, 500, 600, 700, 800) and JetBrains Mono (500) from Google Fonts, self-hosted if possible, and set the font stacks in Section 3 as the global default.
2. Create CSS variables (design tokens) for every color in Section 4, light mode first, named by role (for example --color-primary-button, --color-text-secondary), and replace hard-coded colors component by component.
3. Apply the type scale in Section 3: marketing sizes on workchime.app, app sizes on app.workchime.app. Remove any text below 13 px.
4. Restyle the primary, secondary and danger buttons to Section 5 values, including hover, pressed, disabled and focus states.
5. Restyle the sidebar to the brand navy system in Section 4, including hover, active and unread states.
6. Restyle mentions, badges and the date divider to Section 5 values, including the mention-of-you pill and the matching Activity view.
7. Restyle the composer to Section 5, including the focus state and placeholder color.
8. Fix the canvas so Markdown renders with the Section 3 sizes. Treat this as part of the design pass, because it is the most visible typography failure in the product today.
9. Add the dark-mode token set from Section 4 behind the existing theme switch, and check every screen in both modes.
10. Run a contrast pass: body text, secondary text, buttons, links, badges and sidebar text against their backgrounds, using the ratios in Section 4 as the target sheet. No text below 4.5 to 1 at normal sizes.
11. Update the marketing homepage: hero type sizes, button styles, gradient limited to the two places in Section 5, product mock rebuilt in the real palette with neutral sample content, empty Reviews block replaced by the closing call to action until real reviews exist.
12. Produce the logo export set in Section 6 (SVG plus five PNG sizes, three lockups) and swap the favicon and home-screen icon to the decided icon.
13. Final check: open the app and the homepage side by side. Same fonts, same blues, same navy. If they do not look like one company, the pass is not finished.

## Appendix: contrast summary (WCAG ratios, computed)

- Body text #0F172A on white: 17.85 to 1 (AAA)
- Secondary text #475569 on white: 7.58 to 1 (AAA)
- Muted text #64748B on white: 4.76 to 1 (AA)
- White on primary button #0563CE: 5.70 to 1 (AA)
- White on primary button hover #044FA6: 7.85 to 1 (AAA)
- Link #0563CE on white: 5.70 to 1 (AA)
- White on sidebar navy #0B105F: 16.75 to 1 (AAA)
- Sidebar secondary #C7CBF0 on #0B105F: 10.55 to 1 (AAA)
- Mention text #0456B8 on #E7F0FE: 6.04 to 1 (AA)
- Success #15803D on white: 5.02 to 1 (AA)
- Warning #B45309 on white: 5.02 to 1 (AA)
- Error #DC2626 on white: 4.83 to 1 (AA)
- Dark body #F1F5F9 on #0B1220: 17.09 to 1 (AAA)
- Dark secondary #A8B3C7 on #0B1220: 8.86 to 1 (AAA)
- Dark primary #4D9FFF on #0B1220: 6.88 to 1 (AA)
- Dark button text #06182E on #4D9FFF: 6.55 to 1 (AA)
- Known fail to avoid: white text on brand blue #0678F5 is 4.19 to 1, below AA for normal text. Use #0678F5 for graphics, icons and large elements only, never for white body-size text.

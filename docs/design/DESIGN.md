# Dashboard design

Live code: [ui/app.js](../../ui/app.js) and the styles in [gateway/src/html.ts](../../gateway/src/html.ts). The pictures are the real pages in Chromium with a stand-in engine and test data, not results of the live workspace.

| Home, 360 px | Team, 360 px | One goal, 360 px |
| --- | --- | --- |
| ![Home](home.png) | ![Team](team.png) | ![Goal](task.png) |

![Team at 1440 px](team-wide.png)

## Decisions

- **Two directions were compared.** An animated node graph of all 31 agents, and a plain list by chief. The list won: it reads on a 360 px phone, needs no library, and does not suggest that idle roles are running.
- **Only real activity.** Counts come from finished parts of real tasks. A role that never worked says "Not used yet", and "Working" appears only while its task runs.
- **One accent colour** for actions and work in progress. Amber means waiting, red means failed or destructive.
- **Six places in the navigation**: Home, Tasks, Team, Approvals, Projects, More. At the bottom on phones, at the side from 900 px.
- **No framework, web font, image or animation**, because the owner uses a low-end 32-bit phone.

| Token | Light | Dark |
| --- | --- | --- |
| Background, card | #f3f5f2, #ffffff | #0f1512, #18211c |
| Text, quiet text | #121b16, #55645b | #e7eee9, #9db0a5 |
| Accent, its wash | #0b6e4f, #e6f0ea | #4cc79a, #1c3027 |
| Waiting, failed | #8a5a00, #b3261e | #f0c060, #ff8a80 |

Type: system font, 16 px text, 28.8 px titles. Touch targets of buttons are at least 48 px high. Radius 17.6 px for cards, 9.6 px for controls.

## Checked on 23 December 2026

- No sideways scrolling at 360, 390, 768 and 1440 px on Home, Team, one goal, Memory and More.
- axe-core 4 found no violations on Home, Team and one goal, in the light theme.
- Not checked: the owner's phone, a screen reader, the dark theme with axe, Lighthouse, and field speed.

## Skill

[DESIGN-INTELLIGENCE.md](../skills/DESIGN-INTELLIGENCE.md) stays **proposed**. The outside resources it names were not installed: this dashboard needs none of them, and their licences are not checked.

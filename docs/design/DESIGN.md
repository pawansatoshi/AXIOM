# App design

Live code: [ui/app.js](../../ui/app.js), [ui/chat.js](../../ui/chat.js), [ui/studio.js](../../ui/studio.js) and [ui/app.css](../../ui/app.css). The pictures are the real pages in Chromium with a stand-in engine and test data, not results of the live workspace. `tests/tour.mjs` makes them again.

| Chat | Calculated without AI | Pull request made on the phone | Work | Team |
| --- | --- | --- | --- | --- |
| ![Chat](chat.png) | ![Calculated](calculated.png) | ![Pull request](pull.png) | ![Work](work.png) | ![Team](team.png) |

![Chat at 1440 px](desktop.png)

The dashboard before this change: [home](before/home.png), [one goal](before/task.png).

## Decisions

- **The chat is the first page.** One text field takes questions, research, coding and team goals. The dashboard before it needed the owner to know which form to open.
- **Three directions were compared**: a dashboard with a chat box, a chat with everything behind a menu, and a chat with four fixed neighbours. The last one won: the owner reaches running work, projects and files with one tap, and the answer has the whole screen.
- **Every answer says where it comes from**: calculated, reference text, workspace data or written by AI, with the model and tokens.
- **Only real activity.** Counts come from real tasks. A role that never worked says "Not used yet".
- **Five places**: Chat, Work, Projects, Vault, More. At the bottom on phones, at the side from 900 px.
- **Works without network**: the app starts, shows the last chats and sends waiting messages later.
- **No framework, web font, photo or animation**, because the owner uses a POCO C51, a low-end phone. The app is about 38 KB compressed.
- **System theme**, with a switch for light and dark. Tokens are at the top of `ui/app.css`.

## Checked on 24 December 2026

`AXE=<path to axe.min.js> node tests/preview.mjs <folder> $PWD/tests/tour.mjs` walks through the app at 360 x 740 with 17 checks:

- asking, the answer from a model, markup in an answer staying text, waiting for quota, writing offline
- research, coding, history, renaming, deleting
- editing a file, its branch, the pull request, a failed and a passed test run
- calculations and definitions with no AI request
- the encrypted portable copy
- `tests/tour-portable.mjs` does the same for the portable program
- no sideways scrolling from 320 to 1440 px, touch targets of at least 44 px
- axe-core 4: no violations in the dark and the light theme

Lighthouse on the local server, before the calculators were added: performance 100, accessibility 100, first content after 1.1 s on its simulated slow phone.

Not checked: the owner's phone itself, a screen reader, and field speed.

# Engineering checkpoint

Last update: 2026-12-23

## Position

The gateway and dashboard are live. The engine is finished and tested against stand-ins, but it is **not installed in the owner's Google account yet**. Until then nothing is stored in the real Drive and nothing runs on the real Google schedule.

**Waiting for the owner:** open the one-time setup link and follow [docs/SETUP.md](docs/SETUP.md).

## Acceptance

| Requirement (mission, section 13) | State | Evidence |
| --- | --- | --- |
| Authenticated remote MCP | Proven for sign-in and listing tools | [Live run](https://github.com/pawansatoshi/AI-Autonomous-Workspace/actions/runs/51293618817), SDK 1.x and 2.x |
| REST API | Proven for identity; engine tools not | same run |
| GitHub operations | Not proven | tests with a stand-in only |
| Google Cloud monitoring | Not proven | tests with a stand-in only |
| YouTube Analytics and Gmail, reading | **Proven live** | [Real requests](https://github.com/pawansatoshi/AXIOM/actions/runs/51322385250) returned country, age and gender rows, and reached the mailbox |
| Gmail drafts, approval view, refusal of a changed draft | **Proven live** | [Test draft](https://github.com/pawansatoshi/AXIOM/actions/runs/51325571085) created in the owner's mailbox, checked and deleted |
| Google token renewal | **Proven live** | Production's own six-hourly check renewed both tokens on 2026-12-23 at 17:40 IST, and the [live checks](https://github.com/pawansatoshi/AXIOM/actions/runs/51329898610) did it again |
| Google access without an end date | **Not yet** | The owner must publish the app and reconnect. Until then access ends on 2026-12-30, see [docs/GOOGLE.md](docs/GOOGLE.md) |
| Sending after approval | Not proven live | needs the owner's tap on a real email |
| Drive backup and restore | Not proven | tests with a stand-in only |
| Real AI clients (Claude, ChatGPT) | ChatGPT and Claude Code proven, claude.ai not | The owner's ChatGPT signed in and called `youtube_overview` on 2026-12-23, seen in the security log. Claude Code 2.1.357 [connected on staging](https://github.com/pawansatoshi/AXIOM/actions/runs/51325571085) |
| Scheduled background runs | Not proven | tests with a stand-in only |
| Recovery after interruption | Not proven live | automated tests |
| Handover between agents | Not proven live | automated tests |
| Quota enforcement | Partly | automated tests; real Workers AI usage is counted (42 neurons) |
| No spending | Proven for Cloudflare | Free plan confirmed, see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Google billing status is read after pairing. |
| Mobile dashboard, English and Hindi | Opened in Chromium at 360 px with a stand-in engine | not tried on the owner's phone |
| Security and regression tests | Passing | "Test and publish build" workflow |
| Setup and recovery documents | Written | recovery steps not carried out for real |

## Decisions

- Apps Script and Drive are the foundation, as the owner directed. The Cloudflare Worker is only the door, because Apps Script cannot read request headers.
- The owner pastes a small loader once. The engine itself arrives through the signed connection and updates itself.
- No service that needs a billing account is used.
- Existing projects and Workers of the owner are not touched.

## Next steps for whoever continues

1. Check whether the engine is paired: key `engine_info` in the `settings` table of D1 `uaiw`.
2. If so, change `deploy/live.txt` and push. The checks that are skipped today will run. Record the results above.
3. Test GitHub only on a throwaway branch or repository, after the owner connects the App.
4. Go on with [ROADMAP.md](ROADMAP.md).

YouTube and Gmail run in the gateway (`gateway/src/providers/`) with the owner's own OAuth client, see [docs/GOOGLE.md](docs/GOOGLE.md). To prove them, run the live checks after the owner connects: `connection_status` with `check` makes real requests and reports no private values.

Known gaps: Calendar, Tasks and Contacts need extra permissions in `engine/appsscript.json`, which only the owner can grant. Slides and managing other Apps Script projects are not built.

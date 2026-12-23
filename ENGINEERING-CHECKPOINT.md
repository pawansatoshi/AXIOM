# Engineering checkpoint

Last update: 2026-12-23

## Position

Everything is live. The engine runs in the owner's Google account since 2026-12-23, 17:18 IST: it stores its data in the real Drive, and Google starts it every five minutes without any device. The owner's 67 repositories, 12 of them private, are imported read-only.

## Working without Claude (deadline 30 December 2026)

| What must work alone | State | Evidence |
| --- | --- | --- |
| Start by itself, phone off | **Proven live** | Google's timer, about every 5 minutes |
| Plan and write code, branch, pull request | **Proven live** | The free model wrote [PR 27](https://github.com/pawansatoshi/AXIOM/pull/27) in task `task_ec660445ddb74c89ada7`, 23 December, 15:19 to 15:22 UTC, with no Claude session involved after the goal was given |
| Read a failing test and repair it | Running | The first version passed 79 of 80 tests in [run 51367368140](https://github.com/pawansatoshi/AXIOM/actions/runs/51367368140). The agent had read the failure when the free quota ended at 15:29 UTC |
| Pause at the quota, resume after the reset | Pause proven live | resumes 24 December, 00:00 UTC |
| Take over from a dead worker | **Proven live** | [run 51357046434](https://github.com/pawansatoshi/AXIOM/actions/runs/51357046434) |
| Back up and restore | **Proven live**, except replacing the live state | same run; 63 of 67 repositories were stored |
| Scheduled research workflows | Built, not proven live | GitHub started none of them (0 runs with the event `schedule`), so the engine does |
| Expert team, project memory files | Built, not proven live | 77 automated tests |

Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Dashboard: [docs/design/DESIGN.md](docs/design/DESIGN.md).

Optional for the owner: one more read-only Google permission would show whether billing is linked to the Cloud project. It means pasting the manifest again, and the owner asked on 2026-12-23 to leave the working Apps Script project alone, so do not ask for it. The engine cannot change anything in Google Cloud either way.

## Acceptance

| Requirement (mission, section 13) | State | Evidence |
| --- | --- | --- |
| Authenticated remote MCP | **Proven live** | [run 51331051951](https://github.com/pawansatoshi/AXIOM/actions/runs/51331051951), SDK 1.x and 2.x; the owner's ChatGPT |
| REST API | **Proven live** | [run 51331051951](https://github.com/pawansatoshi/AXIOM/actions/runs/51331051951), with tasks, memory, schedules and import |
| GitHub operations | **Proven live, on this repository only** | [run 51331051951](https://github.com/pawansatoshi/AXIOM/actions/runs/51331051951): branch, two commits, read back, pull request opened and closed, branch deleted. Merging and starting workflows have only run in tests. |
| Google Cloud monitoring | Partly | Project and services are read. The billing status was refused for a missing permission ([run 51331051951](https://github.com/pawansatoshi/AXIOM/actions/runs/51331051951)). |
| YouTube Analytics and Gmail, reading | **Proven live** | [Real requests](https://github.com/pawansatoshi/AXIOM/actions/runs/51322385250) returned country, age and gender rows, and reached the mailbox |
| Gmail drafts, approval view, refusal of a changed draft | **Proven live** | [Test draft](https://github.com/pawansatoshi/AXIOM/actions/runs/51325571085) created in the owner's mailbox, checked and deleted |
| Google token renewal | **Proven live** | Production's own six-hourly check renewed both tokens on 2026-12-23 at 17:40 IST, and the [live checks](https://github.com/pawansatoshi/AXIOM/actions/runs/51329898610) did it again |
| Google access without an end date | **Proven live** | The owner published the app and reconnected both services on 2026-12-23. A real renewal at 18:10 IST with the old tokens still named 2026-12-30. The renewal at 18:30 IST with the new tokens named no end date, see [docs/GOOGLE.md](docs/GOOGLE.md) |
| Sending after approval | Not proven live | needs the owner's tap on a real email |
| Drive backup and restore | **Proven live**, except replacing the live state | [run 51331051951](https://github.com/pawansatoshi/AXIOM/actions/runs/51331051951): a state backup was verified and restored into spare files, and a repository was restored from Drive to a new branch with an identical result |
| Real AI clients (Claude, ChatGPT) | **Proven live** | claude.ai connected on 2026-12-23 and read YouTube and Gmail, seen in the security log. The owner's ChatGPT signed in and called `youtube_overview` on 2026-12-23, seen in the security log. Claude Code 2.1.357 [connected on staging](https://github.com/pawansatoshi/AXIOM/actions/runs/51325571085) |
| Scheduled background runs | **Proven live** | [run 51331051951](https://github.com/pawansatoshi/AXIOM/actions/runs/51331051951): Google's own trigger did the queued work |
| Recovery after interruption | **Proven live** for a lost worker | see above |
| Handover between agents | **Proven live** between two claims of one identity | [run 51331051951](https://github.com/pawansatoshi/AXIOM/actions/runs/51331051951): checkpoint kept, old claim refused |
| Quota enforcement | Partly | Real use is counted: an idle run takes about 0.15 seconds of the 90 minutes a day. The AI limit was reached on 2026-12-23 and work paused. |
| No spending | Proven for Cloudflare | Free plan confirmed, see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Google's billing status cannot be read. The engine has read-only access to Google Cloud, so it cannot cause costs there. |
| Mobile dashboard, English and Hindi | Opened in Chromium at 360 px with a stand-in engine | not tried on the owner's phone |
| Security and regression tests | Passing | "Test and publish build" workflow |
| Setup and recovery documents | Written | recovery steps not carried out for real |

## Decisions

- Apps Script and Drive are the foundation, as the owner directed. The Cloudflare Worker is only the door, because Apps Script cannot read request headers.
- The owner pastes a small loader once. The engine itself arrives through the signed connection and updates itself.
- No service that needs a billing account is used.
- Existing projects and Workers of the owner are not touched.

## Next steps for whoever continues

1. Read the newest "Live checks" run. The step "Google Cloud" reports billing as "not permitted" on purpose.
2. Give a repository write permission only when the owner asks. The system test needs none, and works in this repository only.
3. Go on with [ROADMAP.md](ROADMAP.md).

YouTube and Gmail run in the gateway (`gateway/src/providers/`) with the owner's own OAuth client, see [docs/GOOGLE.md](docs/GOOGLE.md). To prove them, run the live checks after the owner connects: `connection_status` with `check` makes real requests and reports no private values.

Known gaps: Calendar, Tasks and Contacts need extra permissions in `engine/appsscript.json`, which only the owner can grant. Managing other Apps Script projects is not built.

# Roadmap

"Built" means the code exists and passes automated tests against stand-ins. "Proven" means it worked against the real service. Evidence is in [ENGINEERING-CHECKPOINT.md](ENGINEERING-CHECKPOINT.md).

| Step of the mission | Built | Proven live |
| --- | --- | --- |
| 1. Infrastructure audit | yes | yes, except Google's billing status |
| 2. Core: state, sign-in, tasks | yes | yes |
| 3. MCP, REST, OpenAPI, function adapters | yes | yes |
| 4. GitHub, several repositories, automatic import | yes | yes: import of 67, writing in this repository only |
| 5. Google: Drive, Cloud monitoring | yes | yes, except billing status |
| 5b. YouTube, YouTube Analytics, Gmail, in the gateway | yes | reading and drafts yes, sending no ([docs/GOOGLE.md](docs/GOOGLE.md)) |
| 5c. Calendar, Tasks, Contacts, in the engine | code only | no, extra Google permissions are needed |
| 5d. Docs, Sheets and Slides: create, replace, read | yes | in the system test |
| 5e. Managing other Apps Script projects | no | no |
| 6. AI routing, quotas, memory, handover | yes | Workers AI, memory and handover yes, switching between providers no |
| 7. Schedules, retries, recovery | yes | yes, a restore over the live state no |
| 8. Dashboard and Telegram | yes | dashboard used by the owner, Telegram not connected |
| 8b. Expert team of 31 roles, project memory files, timer for GitHub workflows | yes | not yet |
| 8c. Chat, code editor, offline app, answers without AI, portable copy, second address | yes | in the release candidate, not live |
| 9. Zero-cost deployment | yes | yes |
| 10. End-to-end verification | partly | partly |

## Next

1. Prove the parts listed under "Working without Claude" in the checkpoint.
2. Restore the live state once from a backup, with the owner's go-ahead.
3. Measure a team against one agent at an equal budget (`compute/frontier/`).
4. Telegram, and a Gemini key from a project without billing, if wanted.
5. Move Calendar, Tasks and Contacts to the gateway's provider list, then full Drive, Docs, Sheets and Slides.

# Roadmap

"Built" means the code exists and passes automated tests against stand-ins. "Proven" means it worked against the real service. Evidence is in [ENGINEERING-CHECKPOINT.md](ENGINEERING-CHECKPOINT.md).

| Step of the mission | Built | Proven live |
| --- | --- | --- |
| 1. Infrastructure audit | yes | Cloudflare plan yes, Google after pairing |
| 2. Core: state, sign-in, tasks | yes | gateway part yes, Drive state no |
| 3. MCP, REST, OpenAPI, function adapters | yes | MCP and REST identity yes, tools that need the engine no |
| 4. GitHub, several repositories | yes | no, the GitHub App is not connected |
| 5. Google: Drive, Cloud monitoring | yes | no, waits for pairing |
| 5b. YouTube, YouTube Analytics, Gmail, in the gateway | yes | no, waits for the owner's OAuth client ([docs/GOOGLE.md](docs/GOOGLE.md)) |
| 5c. Calendar, Tasks, Contacts, in the engine | code only | no, extra Google permissions are needed |
| 5d. Slides, managing other Apps Script projects | no | no |
| 6. AI routing, quotas, memory, handover | yes | Workers AI yes, the rest no |
| 7. Schedules, retries, recovery | yes | no, waits for pairing |
| 8. Dashboard and Telegram | yes | the page is deployed, Telegram no |
| 9. Zero-cost deployment | yes | gateway yes, engine no |
| 10. End-to-end verification | partly | partly |

## Next

1. Owner opens the setup link and installs the engine ([docs/SETUP.md](docs/SETUP.md)).
2. Live checks for Drive, schedules, backup and restore, handover, Cloud overview.
3. Owner connects GitHub. Test on a throwaway branch or repository before any real project.
4. Connect real Claude and ChatGPT accounts and record the result.
5. Telegram, and a Gemini key from a project without billing, if wanted.
6. Move Calendar, Tasks and Contacts to the gateway's provider list, then full Drive, Docs, Sheets and Slides.

# Offline reference corpus
Import owner-reviewed, lawfully reusable JSONL records with title, source, license and excerpt fields:
```sh
python -m compute.engine.knowledge_import references.jsonl knowledge.db --rights-reviewed
```
The importer does not download or independently verify licenses. Use primary educational or scientific sources, record edition/date in title and a stable source URL. Never label fixture text as real research. SQLite FTS5 must be available. Search is extractive, not generative; unmatched questions remain unanswered. No corpus is bundled yet.

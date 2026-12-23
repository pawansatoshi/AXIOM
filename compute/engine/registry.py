"""Give every repository its own project folder. Existing folders and files are never overwritten."""
from .store import Project, now, read_json, write_json

SYSTEM = ["Project Registry", "Agent Configuration", "Resource Management", "Shared Knowledge",
          "Security Policies", "System Reports"]
COMMON = ["Project Memory", "Research", "Source Snapshots", "Campaigns", "Backups"]
CAMPAIGN = ["Official Rules", "Evaluation Criteria", "Datasets", "Algorithms", "Experiments", "Checkpoints",
            "Failed Strategies", "Verified Results", "Leaderboard", "Submission Candidates", "Compliance",
            "Reports"]


def create(project, repo):
    made = not project.dir.exists()
    for d in COMMON:
        project.path(d).mkdir(parents=True, exist_ok=True)
    defaults = {"CURRENT_STATE.json": {"status": "registered", "repository": repo["full_name"], "updated": now()},
                "TASK_QUEUE.json": {"jobs": {}}, "BEST_RESULTS.json": {},
                "RESOURCE_USAGE.json": {"spend_usd": 0, "runs": []},
                "CAMPAIGN_REQUIREMENTS.json": {}, "RECOVERY_MANIFEST.json": {"checkpoints": []}}
    for name, value in defaults.items():
        if not project.path(name).exists():
            write_json(project.path(name), value)
    texts = {"PROJECT_CONTEXT.md": f"# {project.name}\n\nRepository: {repo['full_name']} ({repo['visibility']})\n",
             "MISSION.md": f"# {project.name} mission\n\nNo mission recorded yet.\n",
             "LESSONS_LEARNED.md": f"# {project.name} lessons\n", "EXPERIMENT_HISTORY.jsonl": ""}
    for name, text in texts.items():
        if not project.path(name).exists():
            project.path(name).write_text(text, encoding="utf-8")
    return made


def campaign(project, name):
    for d in CAMPAIGN:
        project.path("Campaigns", name, d).mkdir(parents=True, exist_ok=True)


def sync(root, repos):
    """repos: [{full_name, visibility}]. Returns the names of newly created projects."""
    from pathlib import Path
    root = Path(root)
    for d in SYSTEM:
        (root / "_SYSTEM" / d).mkdir(parents=True, exist_ok=True)
    file = root / "_SYSTEM" / "Project Registry" / "projects.json"
    known, new = read_json(file, {}), []
    for repo in repos:
        name = repo["full_name"].split("/")[1]
        if create(Project(root, name), repo):
            new.append(name)
        known.setdefault(name, {"registered": now(), "active": False}).update(
            repository=repo["full_name"], visibility=repo["visibility"], seen=now())
    write_json(file, known)
    return new

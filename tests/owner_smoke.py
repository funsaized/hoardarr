"""Exercise owner-only effects in a fresh disposable Swamp demo, with no curator process."""

from pathlib import Path
import tempfile
from uuid import uuid4

from library_smoke import cli


def exercise(repo):
    def adapter(op, **inputs):
        return cli(repo, "library", "adapter-call", frame={"version": 1, "op": op, "input": inputs})

    def board(op, **inputs):
        result = cli(repo, "library", "board-call", frame={"version": 1, "op": op, "input": inputs})
        assert not isinstance(result, dict) or not result.get("error"), result
        return result

    root = Path(repo).resolve()
    assert board("owner.read")["rules"]["profile"] == "demo"
    assert not board("messages.list")
    assert "briefs.save" not in adapter("capabilities")["operations"]
    idea = board("messages.put", text="Could you suggest a weekly rule?", key=str(uuid4()))
    claim = adapter("work.claim", id=idea["id"])
    answer = dict(
        id=idea["id"],
        token=claim["token"],
        reply=dict(kind="question", text="How about Fridays?", choices=[]),
        drafts=[
            dict(
                kind="brief",
                settings=dict(
                    text="Suggest three mysteries every Friday",
                    cadence="friday",
                    timezone="America/New_York",
                ),
            )
        ],
    )
    review = adapter("work.reply", **answer)
    assert review == adapter("work.reply", **answer)
    assert review["state"] == "question" and review["responder"] == "adapter.local"
    assert review["plan"][0]["proposal"]["settings"]["acquisition"] == "suggestions"
    assert not board("briefs.list") and "token" not in review
    declined = board(
        "messages.decide",
        id=idea["id"],
        slot=0,
        key=str(uuid4()),
        revision=review["plan"][0]["revision"],
        choice=dict(kind="cancel"),
    )
    assert declined["plan"][0]["result"] == "cancelled"
    assert not board("briefs.list")
    print("Adapter proposed a draft twice. One owner cancellation, no scheduled work.")
    text = "Get Fixture S01E02"
    saved = board("messages.put", text=text, key=str(uuid4()))
    cli(repo, "library", "tick")
    question = board("messages.get", id=saved["id"])
    assert question["state"] == "question" and len(question["plan"]) == 1
    step = question["plan"][0]
    resolution = board("titles.resolve", mediaKind="tv", query="Fixture")
    assert sorted(c["year"] for c in resolution["candidates"]) == [2004, 2026]
    selected = next(c for c in resolution["candidates"] if c["year"] == 2026)
    assert selected["ownership"] and selected["originalTitle"]
    choice = dict(
        id=saved["id"],
        slot=0,
        revision=step["revision"],
        key=str(uuid4()),
        choice=dict(
            kind="title",
            proposal=dict(
                resolutionId=resolution["resolutionId"],
                tmdbId=selected["tmdbId"],
                selection=dict(scope="episode", season=1, episode=2),
            ),
        ),
    )
    # Drop the response entirely. Each CLI invocation is a new process and no Pi or stream is running.
    board("messages.decide", **choice)
    cli(repo, "library", "tick")
    replay = board("messages.decide", **choice)
    assert replay == board("messages.get", id=saved["id"])
    assert replay["state"] == "answered" and replay["plan"][0]["result"] == "accepted"
    request_id = replay["plan"][0]["requestId"]
    cli(repo, "run")
    status = board("requests.get", id=request_id)["requests"][0]
    assert status["status"] == "fulfilled" and status["total"] == status["delivered"] == 1
    item = status["items"][0]
    subject, at = item["key"], item["verifiedAt"]
    assert subject == "e-102" and at
    receipts = board("files.get", subject=subject)
    assert len(receipts) == 1 and receipts[0]["verifiedAt"] == at
    request_list = board("owner.read", view="requests")
    assert request_list["total"] == 1 and request_list["items"][0]["request"] == request_id
    paths = list((root / "payload/library").rglob("*S01E02*.mkv"))
    assert len(paths) == 1 and paths[0].resolve().is_relative_to(root)
    file = paths[0]
    check = dict(subject=subject, verifiedAt=at)
    assert board("copies.inspect", **check)["state"] == "present"
    # Move aside only this synthetic payload, and verify the guard when the storage root disappears.
    library = root / "payload/library"
    backup = root / "fixture-detached"
    library.rename(backup)
    try:
        assert board("copies.inspect", **check)["state"] == "offline"
    finally:
        backup.rename(library)
    held = root / "retained.fixture"
    file.rename(held)
    absent = board("copies.inspect", **check)
    assert absent["state"] == "absent"
    assert board("owner.read", item=subject)["detail"]["work"]["possession"] == "missing"
    assert board("owner.read", view="requests")["total"] == 1
    recovery = dict(
        key=str(uuid4()), subject=subject, absence=dict(verifiedAt=at, revision=absent["revision"])
    )
    accepted = board("copies.request", **recovery)
    assert accepted == board("copies.request", **recovery) and accepted["count"] == 1
    cli(repo, "library", "tick")
    cli(repo, "run")
    assert file.read_bytes() == held.read_bytes()
    assert len(list(library.rglob("*S01E02*.mkv"))) == 1
    assert len(board("files.get", subject=subject)) == 2
    history = board("owner.read", item=subject)["detail"]["receipts"]
    assert len(history) == 2 and history[1]["missingAt"] and not history[1]["unread"]
    assert history[0]["unread"]
    print(
        "One ambiguous turn, one target and receipt, one explicit recovery, two retained receipts"
    )


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="hoardarr-owner-") as directory:
        cli(directory, "init", "--profile", "demo", "--no-pull")
        exercise(directory)

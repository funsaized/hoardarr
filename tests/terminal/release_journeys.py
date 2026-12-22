"""Bind the terminal jobs, disconnection replays and task card to their captured results."""
import argparse
import json
from pathlib import Path
import re

from release_evidence import digest, regular, require


RUNS = {
    "parity": "authority installed walk turn decisions replacement weekly matrix reattach edit fast linked",
    "journeys": ("replay pause conflict unlink copies series identity library hunt-guards hunt-switch "
                 "hunt-take hunt episode faults race reserve curator-race curator-owner"),
    "witness": "isolation",
    "paused": "paused-owner",
    "volume": "curator-stop curator",
    "takes": "committed reserved",
    "tours": "tour still intake500 intake5000",
}
SMOKES = ["archive", "briefs", "night_shift", "requests", "episode_coverage compact",
          "episode_coverage explicit", "episode_coverage queued", "episode_review"]


def ledger(lines, names):
    """A late success never changes the result of a failed trial."""
    started = set()
    history = {name: [] for name in names}
    for line in lines:
        match = re.fullmatch(r"(.+?) (start|PASS|FAIL) (?:[0-9-]+T)?\d\d:\d\d:\d\dZ?", line)
        require(match, "Unexpected replay output")
        test, event = match.groups()
        require(test in history, "Unidentified replay " + test)
        if event == "start":
            require(test not in started, "Overlapping replay " + test)
            started.add(test)
        else:
            require(test in started, "No replay start " + test)
            started.remove(test)
            history[test].append(event)
    require(not started and all(history.values()), "Missing or incomplete replay")
    return history


def study(folder, n, packaged):
    label = "offline-tour" if packaged else "study"
    results = [json.loads(s) for s in regular(folder, f"logs/{label}{n}").read_text().splitlines()]
    require(len(results) == 2, "Both motion profiles required")
    for still, item in zip((False, True), results, strict=True):
        proof = item["receipt"]
        require(item["automated"] is True and item["packaged"] == packaged and
                item["still"] == still and item["pin"] == proof["release"] == "SOUTH" and
                item["resumed"] is True and proof["bytes"] == 59 and proof["id"] == "radio"
                and re.fullmatch("[a-f0-9]{64}", proof["sha"]), "Wrong walkthrough outcome")
        mode = "still" if still else "normal"
        item["recording"] = digest(regular(folder, f"{label}{n}/{mode}/study.cast"))
    return results


def conversation(folder, n):
    """Repaint both visits, including preview expiry and the separately saved answer."""
    from take import Terminal
    name = regular(folder, f"logs/thread-proof{n}").read_text().strip()
    require(re.fullmatch("thread" + n + "[a-z]?", name), "Unknown conversation capture")
    proof = json.loads(regular(folder, name+"/run.log").read_text().splitlines()[-1])
    require(re.fullmatch("msg-[0-9a-f]{64}", proof["message"]) and proof ==
            dict(message=proof["message"], fragments=100, reconnect=True, answers=1,
                 requests=0, paid_calls=0), "Unexpected conversation effect")
    path = regular(folder, name+"/progress.cast")
    lines = iter(path.read_text().splitlines())
    header = json.loads(next(lines))
    require(header["version"] == 3 and header["term"] ==
            dict(cols=80, rows=24, type="xterm-256color"), "Different conversation terminal")
    vt = Terminal()
    prefix = "Looking at the lighthouse"
    reply = "The lamp is in the east tower."
    steps = [
        ("thread", ["Turn in progress", "Which copy was checked?"]),
        ("preview", ["Draft", prefix+" 99"]),
        ("back", ["Conversations", "Which copy was checked?"]),
        ("detached", ["demo $"]),
        ("reopened", ["Draft", prefix+" 99"]),
        ("ended", ["R to "]),
        ("answer", [reply, "Which copy was checked?"]),
        ("exit", ["demo $ exit"]),
    ]
    seen = {}
    # Fragment rate and paint rate are distinct. Count coalesced progress
    # updates during the first visit separately from the redisplayed preview.
    paints = []
    for frame, line in enumerate(lines, 1):
        delay, mode, data = json.loads(line)
        require(mode == "o" and delay >= 0, "Unexpected event")
        vt.feed(data.encode())
        visible = vt.text()
        require("Different conversation" not in visible, "Turn leaked between threads")
        update = re.search(re.escape(prefix) + r" (\d+)\b", visible)
        if update and "back" not in seen:
            index = int(update[1])
            require(index < proof["fragments"], "Unexpected fragment")
            if not paints or paints[-1] != index:
                paints.append(index)
        if steps and all(word in visible for word in steps[0][1]):
            key, _ = steps.pop(0)
            seen[key] = frame
        if "ended" in seen:
            require(prefix not in visible, "Preview outlived its turn")
        else:
            require(reply not in visible, "Premature answer")
    require(not steps, "Missing conversation cells")
    require(paints and paints[-1] == 99, "Missing final preview")
    return dict(**proof, frames=seen, visible_updates=paints, recording=digest(path))


def curator_recordings(folder, n, attempts):
    """Check the unedited SSH sessions and delivery oracle for every attempt."""
    from check_curator import check

    for kind in ("committed", "reserved"):
        for index, status in enumerate(attempts[kind], 1):
            name = f"takes{n}" + (f"-r{index}" if index > 1 else "")
            directory = folder / name / kind
            for cast in ("owner", "curator"):
                regular(folder, f"{name}/{kind}/{cast}.cast")
            evidence = json.loads(regular(folder, f"{name}/{kind}/oracle.json").read_bytes())
            require(evidence["cut"] == kind and evidence["reserved"] == 2576980378,
                    "Different cut or reservation")
            result = check(directory, evidence, inline=True)
            cells = regular(folder, f"{name}/{kind}-cells")
            if status == "FAIL":
                require("AssertionError" in cells.read_text(), "Missing original cell failure")
                cells = regular(folder, f"{name}/{kind}-rechecked")
            require(json.loads(cells.read_bytes()) == result, "Changed SSH replay")


def assess(folder, n):
    groups = {}
    for group in [*RUNS, "smokes"]:
        lines = regular(folder, f"logs/{group}{n}").read_text().splitlines()
        if group == "smokes":
            require(re.fullmatch(r"r\.[a-zA-Z0-9]{8}", Path(lines.pop(0)).name), "Unknown smoke fixture")
            groups[group] = ledger(lines, SMOKES)
        else:
            groups[group] = ledger(lines, RUNS[group].split())
    require(all(v[-1] == "PASS" for g in groups.values() for v in g.values()), "Unresolved task replay")
    curator_recordings(folder, n, groups["takes"])

    def evidence(test):
        return regular(folder, f"parity{n}/{test}/run.log").read_text().splitlines()

    fast = json.loads(evidence("fast")[-1])
    require(fast["subject"] == "m-4002" and fast["requests"] == fast["targets"] == fast["adds"] ==
            fast["receipts"] == 1 and fast["debit"] == 0 and
            re.fullmatch("[0-9a-f]{64}", fast["sha256"]), "Lost or duplicated selection")
    require("Three accepted keys, one withdrawn, one overlapping episode and one verified receipt e-102"
            in evidence("reattach"), "Missing accepted or withdrawn command")
    require("One linked answer, original subject, draft consumed, no acquisition" in evidence("linked"),
            "Incomplete linked draft confirmation")
    captures = {}
    for point in ("before", "reserve", "commit", "withdraw"):
        for end in ("send", "reopen"):
            name = f"{end}-{point}.cast"
            captures[name] = digest(regular(folder, f"parity{n}/reattach/{name}"))
    walks = [study(folder, n, packaged) for packaged in (False, True)]
    require(len({r["receipt"]["sha"] for pair in walks for r in pair}) == 1, "Different walkthrough files")
    return dict(runs=groups, recordings=captures, lost_reply=fast, automated=walks,
                conversation=conversation(folder, n),
                human=dict(participants=0, status="UNTESTED"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base", type=Path)
    parser.add_argument("n", choices=["7", "8"])
    args = parser.parse_args()
    print(json.dumps(assess(args.base, args.n), sort_keys=True, indent=2))

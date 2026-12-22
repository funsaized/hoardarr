"""Recompute the migration comparisons from the sealed exports, without any running service.

The original in-place checks also verified disk identity and live leases. This
offline pass binds those observations to the retained exports and command keys.
"""
import argparse
from collections import Counter
import json
from pathlib import Path
import re
import sys
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from terminal.check_mapping import digest, packed
from terminal.compare_contracts import compare, read
from terminal.compare_resume import compare as compare_session
from release_evidence import digest as hash_file, regular, require


def load(base, name):
    return json.loads(regular(base, name).read_bytes())


def marked(path):
    identity, rows = read(path)
    exported = load(path, "export.json")
    mapping = load(path, "mapping-v1.json")
    checksum = mapping.pop("digest")
    require(mapping["format"] == "mapping-v1" and checksum == digest(mapping)
            and not mapping["unresolved"], "Incomplete mapping")
    require(mapping["context"] == rows["installation", "mapping-v1"]
            and mapping["installation"] == identity
            and mapping["exportDigest"] == exported["digest"]
            and mapping["schemas"]["library"] == exported["version"]
            and mapping["counts"] == Counter(group for group, _ in rows), "Wrong export")
    old = {packed(list(key)): value for key, value in rows.items()}
    names = {link["source"]: link for link in mapping["handles"]}
    require(len(mapping["handles"]) == len(old) and set(names) == set(old), "Incomplete keys")
    inverse = {}
    for key, payload in old.items():
        expected = str(uuid.uuid5(uuid.NAMESPACE_DNS, packed(["hoardarr", identity, key])))
        require(names[key]["digest"] == digest(payload) and names[key]["handle"] == expected
                and expected not in inverse, "Unstable identity")
        inverse[expected] = key
    require(mapping["inverse"] == inverse, "Inexact inverse")
    return dict(records=len(rows), sha256=checksum, matched=mapping["matchedDeliveries"])


def imported_copy(path, destination):
    """Reopen both generations and prove that every referenced object survived."""
    summary = marked(path)
    mapping = load(path, "mapping-v1.json")
    exported = load(path, "export.json")
    require(mapping == load(destination, "mapping-v1.json") and
            exported == load(destination, "source.json"), "Different imported generation")
    crosswalk = load(destination, "catalog.json")["crosswalk"]
    links = {row["source"]: row for row in crosswalk}
    require(len(links) == len(crosswalk) == summary["records"], "Incomplete imported identities")
    for row in mapping["handles"]:
        link = links[row["source"]]
        require(link["digest"] == row["digest"] and link["refs"] == row["refs"],
                "Different catalog reference")
    objects = {r["value"]["blob"] for r in exported["records"]
               if isinstance(r["value"], dict) and "blob" in r["value"]}
    for base in (path, destination):
        root = base / "objects"
        require(not root.is_symlink() and {p.name for p in root.iterdir()} == objects,
                "Unmatched object")
        for sha in objects:
            require(re.fullmatch("[0-9a-f]{64}", sha) and
                    hash_file(regular(base, "objects/" + sha)) == sha, "Changed object")
    return dict(summary, objects=len(objects))


def recovered_files(reports, witness):
    identity, before = read(reports / "afterlivecheck")
    restored, after = read(reports / "recovered")
    require(witness["unexplained"] == 0 and identity == restored == witness["installation"]
            and before.keys() == after.keys() and len(after) == witness["records"], "Restore drift")
    verified = {(row["group"], row["path"]): row for row in witness["verified"]}
    require(len(verified) == len(witness["verified"]) == 5, "Incomplete file checks")
    for key, source in before.items():
        target = after[key]
        if key == ("installation", "mapping-v1"):
            require(target == dict(source, observedAt=target["observedAt"]), "Different generation")
        elif key[0] in ("library-file", "staging-file", "downloader-file"):
            proof = verified.pop(key)
            for field in ("bytes", "sha256"):
                require(proof[field] == source[field] == target[field], "Different restored file")
            require(proof["original"] == source["modified"] and proof["restored"] == target["modified"],
                    "Wrong timestamp evidence")
            for item in (source, target):
                item.pop("modified")
                item.pop("identity", None)
            require(source == target, "Unexpected file difference")
        else:
            require(source == target, "Unexplained record difference")
    require(not verified, "Unmatched file")


def compose(base, n, old):
    reports = base / ("compose-r" + ("c" if old else "f") + n) / "reports"
    log = "compare-restore" if old else "compose-clean"
    saved = regular(base, "logs/" + log + n).read_text().splitlines()
    observations = [json.loads(s) for s in saved if s.startswith('{"installation":')]
    recovered_files(reports, observations[-1])
    phases = ["applied", "afterlivecheck", "recovered"]
    result = {}
    if old:
        phases += ["frozen", "returned"]
        result["rollback"] = compare(reports / "frozen", reports / "returned", "shadow")
        result["apply"] = compare(reports / "frozen", reports / "applied", "applied")
        require(load(reports, "messages.get") == load(reports, "rollback-question"),
                "Original question lost")
    result["mappings"] = {p: imported_copy(reports / p, reports / (p+"-copy")) for p in phases}
    result["resume"] = compare_session(reports / "applied", reports / "afterlivecheck",
                                       [("session" if old else "clean") + n])
    result["files"] = len(observations[-1]["verified"])
    return result


def demo_path(base, n):
    # Both releases can share a private work area. Follow the exact run that
    # produced this release's archive, even if its original path has moved.
    log = regular(base, f"logs/demo-archive{n}").read_text().splitlines()
    run = Path(log[0]).name
    prefix = "Disposable upgrade /tmp/terminal-qa-" + run[2:] + "/"
    name = log[1].removeprefix(prefix)
    require(re.fullmatch(r"r\.[A-Za-z0-9]{8}", run) and log[1].startswith(prefix)
            and re.fullmatch(r"hoardarr-upgrade-[a-z0-9_]+", name), "Mismatched demo archive")
    return regular(base, f"{run}/{name}/mapping/mapping-v1.json").parents[1]


def demo(base, n):
    old = demo_path(base, n)
    source = old / "mapping"
    return dict(mapping=imported_copy(source, old / "mapped"),
                upgrade=compare(old / "before", old / "after", "applied"))


def draft_transition(saved, opened):
    """An omitted refinement flag can become explicit on first reopen."""
    require(saved["binding"] == opened["binding"], "Wrong terminal binding")
    old, new = saved["draft"], opened["draft"]
    require(old["value"] == "Keep the original release" and old["pos"] == len(old["value"]),
            "Wrong draft text or cursor")
    extra = {k: new[k] for k in new.keys() - old.keys()}
    defaults = {"short": False, "second": False, "query": "", "filter": "", "gen": 0}
    require(extra.keys() <= defaults.keys() and
            packed({**old, **{k: defaults[k] for k in extra}}) == packed(new),
            "Changed draft")
    return extra


def pending_choice(base, n):
    """Prove reapply or upgrade kept a terminal pin and its original journal."""
    stem = regular(base, f"logs/pin-proof{n}").read_text().strip()
    require(re.fullmatch("pinapply" + n + "[a-z0-9]+", stem), "Unknown pin rehearsal")
    log = regular(base, "logs/" + stem).read_text().splitlines()
    result = json.loads(log[-1])
    require(result["compatible"] == (n == "7") and
            ("Verified " in log[-2] and result["file"] in log[-2] and result["manifest"] in log[-2]),
            "Delivery or compatibility witness changed")
    saved = load(base, stem + "/before-client.json")
    opened = load(base, stem + "/after-client.json")
    require(draft_transition(saved, opened) == result["defaults"] and
            digest(saved["draft"]) == result["draft"], "Wrong draft record")
    for phase in ("before", "after"):
        folder = regular(base, f"{stem}/{phase}/export.json").parent
        other = base / stem / (phase + "-copy")
        proof = imported_copy(folder, other)
        require(proof["records"] == result["records"] + 1, "Changed record count")
        regular(base, stem + "/" + phase + ".cast")
        installation, rows = read(folder)
        require(installation == result["installation"] and
                rows.pop(("installation", "mapping-v1")) == result[phase], "Different generation")
        if phase == "before":
            original = rows
        else:
            require(rows == original, "Pending pin or installed evidence changed")
    a, b = result["before"], result["after"]
    require(a["generation"] == b["generation"] == "original" and a["observedAt"] < b["observedAt"]
            and (a["runtime"] == b["runtime"]) == result["compatible"], "Wrong release transition")
    return result


def alternate(base, phase):
    """Match the native export, independent generation and second verification to disk."""
    log = regular(base, "logs/" + phase).read_text()
    parts = re.split(r"^(/var/tmp/qa-mapping-[A-Za-z0-9]{8})\n", log, flags=re.M)
    require(len(parts) == 3, "Missing or ambiguous native export")
    _, work, tail = parts
    rows = []
    for _ in range(3):
        tail = tail.lstrip()
        document, end = json.JSONDecoder().raw_decode(tail)
        tail = tail[end:]
        rows.append(document)
    source, imported, verified = rows
    require(not tail.strip() and verified == imported and imported["passed"] is True
            and imported["generation"] == work + "/alternate", "Unverified alternate generation")
    folder = base / phase
    _, records = read(folder)
    checksum = load(folder, "export.json")["digest"]
    expected = dict(records=len(records), digest=checksum)
    if ("installation", "mapping-v1") in records:
        mapping = marked(folder)
        expected.update(mapping=mapping["sha256"], unresolved=0,
                        matchedDeliveries=mapping["matched"])
    counts = Counter(group for group, _ in records)
    files = [v for (group, _), v in records.items() if group in ("staging-file", "library-file")]
    require(source == dict(expected, export=work + "/export")
            and all(verified[k] == v for k, v in expected.items())
            and verified["groups"] == counts and verified["filesWithContentHashes"] == len(files)
            and files and all(re.fullmatch("[a-f0-9]{64}", v["sha256"]) for v in files),
            "Alternate generation differs from export")
    return dict(expected, files=len(files))


def native(base, n):
    def path(name):
        return base / name.replace("~", n)
    phases = ("cand~-compare", "return~-compare", "applied~", "recover~-compare",
              "shadow~", "clean~-compare", "shadowclean~", "fault~before", "fault~after")
    imports = (*phases, "before~", "revert~-compare")
    return dict(mappings={p: marked(path(p)) for p in phases},
                imports={p: alternate(base, p.replace("~", n)) for p in imports},
                clean=compare(path("clean~-compare"), path("shadowclean~"), "shadow"),
                upgrade=compare(path("before~"), path("cand~-compare"), "upgrade"),
                shadow=compare(path("cand~-compare"), path("shadow~"), "shadow"),
                rollback=compare(path("before~"), path("revert~-compare"), "rollback"),
                returned=compare(path("before~"), path("return~-compare"), "upgrade"),
                applied=compare(path("revert~-compare"), path("applied~"), "applied",
                                path("return~-compare")),
                recovered=compare(path("applied~"), path("recover~-compare"), "forward"),
                interrupted=compare(path("fault~before"), path("fault~after"), "interrupted"))


def reconcile(base, n):
    require(__debug__ and n in ("7", "8"), "Assertions required")
    return dict(demo=demo(base, n), pending=pending_choice(base, n), compose=compose(base, n, True),
                clean_compose=compose(base, n, False), native=native(base, n))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base", type=Path)
    parser.add_argument("n", choices=["7", "8"])
    options = parser.parse_args()
    print(json.dumps(reconcile(options.base, options.n), indent=2, sort_keys=True))

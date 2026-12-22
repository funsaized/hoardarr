"""Inventory the assertions on each side of owner HTTP retirement.

Run on the full source trees. This is a source comparison, separate from the
recorded test outcomes. Never treat presence of a test as a passing result.
"""
import argparse
import json
from pathlib import Path
import re

from release_evidence import digest, regular, require


# Old driver, behavior to retain, and the files exercising the replacement.
# CSS geometry, browser origins, SSE, image fetching and web routing end with
# the HTTP service. Test cells, permission boundaries and resumption directly.
PORTS = [
    ("owner_accessibility.cjs", "Focus, action names, reduced motion, small and enclosed terminals",
     "demo.test.mjs check_frames.py pty_checks.py animation.py"),
    ("owner_browser.cjs", "Inspect, navigate, return, transfer state, library ranges",
     "matrix.py library_take.py owner_take.py stats_refresh.test.mjs"),
    ("owner_demo_browser.cjs", "Episode resolution, duplicate decision, arrival and verified file",
     "episode_take.py check_episode.py matrix.py"),
    ("owner_demo_browser.cjs", "Two-part turn, Friday cadence, membership, conflicts and finale",
     "turn.py decisions.py brief_edit.py"),
    ("owner_demo_browser.cjs", "Custody, stop, missing volume, local identity, attribution, wrong release",
     "copies_take.py authority.py decisions.py weekly.py replacement.py"),
    ("owner_metrics.cjs", "Cold, prior, current and lost hint, independent writer comparison",
     "storage.py benchmark.py hint_loss.py compare_readers.ts"),
    ("owner_races.cjs", "Stalled reply, changed view, draft, superseded range and cursor",
     "stats_refresh.test.mjs linked_draft.py command_faults.py reader_test.ts"),
    ("owner_recovery.cjs", "Paused partial, switch, receipt, incident, missing volume",
     "switch_reading_test.ts linked_draft.test.mjs settings_test.ts paused_owner.py"),
    ("stats_browser.js", "Range, duplicate readings, receipt list, hidden stale reply",
     "stats_refresh.test.mjs stats_socket_test.ts"),
    ("stats_timing.js", "Range switching over the private socket, retained counts and read reuse",
     "stats_socket_test.ts stats_ranges.py stats_refresh.test.mjs"),
    ("owner_image.sh", "Runtime digests, immutable application, private sockets and generated units",
     "package_guest.py native_fence.sh"),
    ("owner_socket.py", "Private modes, unauthorized and malformed requests, no replay",
     "broker_test.py broker_handoff_test.py installed_isolation.py"),
    ("owner_package.sh", "Package launch, real Swamp identities, script smoke and terminal reconnect",
     "package_guest.py access_test.ts installed.py"),
    ("board_reads_test.ts", "Read/command separation, no remote artwork dependency",
     "reader_test.ts broker_handoff_test.py demo.test.mjs"),
    ("owner_http_test.ts", "Policy expiry, incomplete refresh, lost response, restart, streams",
     "settings_test.ts stats_socket_test.ts command_faults.py broker_handoff_test.py reader_test.ts"),
    ("chat_stream_test.ts", "Message-scoped progress, reconnect, split frames, expiry and bounds",
     "chat_test.ts installed_isolation.py"),
    ("owner_server.ts", "Isolated fixtures, delayed replies, feed loss and switch rehearsal",
     "storage_server.ts serve_fixture.ts faults.py switch_reading_test.ts"),
]

# Keep the workload, typed comparisons, independent writer oracles and
# archived numbers. Track support programs as well as top-level drivers.
for drivers, purpose, replacements in [
    ("bridge.cjs guest.sh units.sh units.ts control.py",
     "Fresh appliance, clock bounds, isolated catalog and pinned executable checks",
     "appliance.py appliance.sh in_guest.py package_guest.py"),
    ("browser.cjs http.cjs interaction.cjs",
     "First paint, query age, correct visible rows, input and navigation",
     "benchmark.py startup.py navigation.py check_frames.py"),
    ("files.cjs worker.ts",
     "Pinned receipts, acknowledgements, duplicate keys, checkpoint and message revisions",
     "matrix.py installed_io.py check_library.py recovery.py"),
    ("load.cjs provider.py trace.py",
     "Profile load, idle resource accounting, daemon growth and blocked consumers",
     "daemon_paint.py idle.py parallel.py release_metrics.py"),
    ("faults.cjs return.cjs invalidation.ts",
     "Late reads, invalidation during a pending read, lost source and parked selections",
     "reader_test.ts faults.py expiry.py returns.py"),
    ("write.cjs completion.sh",
     "Command latency from input, independent result check and delivered file",
     "check_installed_io.py installed_io.py portable.py"),
    ("lifecycle.py", "External addition, new version, deletion, recreation and rename",
     "label_changes.py storage.py"),
]:
    PORTS.extend(("owner_perf/" + name, purpose, replacements) for name in drivers.split())

# Identify removed cache, origin, standby pool and browser policy tests by
# their original declaration lines in the compatible tree. Every other title
# in these mixed suites must still exist in the terminal source.
MIXED = {
    "board_test.ts": {
        "catalog invalidation and subscriber backpressure": [56, 89, 120, 202, 218, 227],
        "HTTP host and origin": [255, 309],
    },
    "owner_model_test.ts": {
        "policy guard": [642],
        "HTTP writer pool and socket standby": [663, 696, 731, 781, 807],
    },
    "owner_view_test.ts": {},
    "board_reference_test.ts": {},
    "library_stats_test.ts": {
        "typed Stats summary, chart destination and legacy capabilities": [167],
    },
    "native_test.ts": {
        "private terminal service lifecycle, permissions and research separation": [131],
    },
}
BASELINES = ("comparison.csv", "parallel.csv", "parallel-earlier.csv", "parallel-release.csv")


def titles(source):
    for n, line in enumerate(source.read_text().splitlines(), 1):
        match = re.match(r'^Deno\.test\("((?:\\.|[^"])*)"', line)
        if match:
            yield n, match.group(1)


def inventory(previous, current, compatible):
    require((current / "deploy/board").exists() == compatible, "Wrong product generation")
    cases = {}
    for name, title, tests in PORTS:
        source = regular(previous, "tests/" + name)
        if not compatible:
            require(not (current / "tests" / name).exists(), "Obsolete driver " + name)
        witnesses = {"tests/terminal/" + f for f in tests.split()}
        group = cases.setdefault(name, dict(original=digest(source), replacements=[]))
        group["replacements"].append(dict(scope=title, sources={
            f: digest(regular(current, f)) for f in sorted(witnesses)
        }))
    retained = {}
    for name in BASELINES:
        rel = "tests/owner_perf/" + name
        retained[rel] = digest(regular(previous, rel))
        require(digest(regular(current, rel)) == retained[rel], "Comparison changed " + name)
    for name in ("owner_smoke.py", "library_smoke.py", "owner_publication.py", "owner_upgrade.py",
                 "owner_switch.ts", "owner_fixture.ts", "owner_perf/authority.py", "owner_perf/seed.ts",
                 "owner_perf/metrics.py", "owner_perf/report.py", "owner_perf_test.py",
                 "library_stats_test.ts", "native_test.ts", "terminal/meter_test.ts",
                 "terminal/meter_probe.ts", "owner_perf/stress.sh", "owner_perf/views.ts",
                 "owner_perf/transfer-worker.ts", "owner_perf/agreement.ts", "owner_perf/delta.ts",
                 "owner_perf/model.ts", "owner_perf/session.ts", "owner_perf/source.ts",
                 "owner_perf/parity.ts"):
        retained["tests/" + name] = digest(regular(current, "tests/" + name))
    locations = {}
    for path in sorted((current / "tests").rglob("*_test.ts")):
        for _, title in titles(path):
            locations.setdefault(title, []).append(path.relative_to(current).as_posix())
    tests = []
    for name, rules in MIXED.items():
        changed = {line: scope for scope, lines in rules.items() for line in lines}
        for line, title in titles(regular(previous, "tests/" + name)):
            scope = changed.pop(line, None)
            if scope is None:
                require(len(locations.get(title, [])) == 1, "Missing or duplicated test " + title)
            tests.append(dict(source=name, line=line, title=title, replaced=scope,
                              present=locations.get(title, [])))
        require(not changed, "Original suite changed " + name)
    return dict(compatible=compatible, ports=cases, retained=retained, tests=tests)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("previous", type=Path, help="Compatible milestone 7 source")
    parser.add_argument("current", type=Path)
    parser.add_argument("--compatible", action="store_true")
    a = parser.parse_args()
    print(json.dumps(inventory(a.previous, a.current, a.compatible), indent=2))

"""Rebuild the functional decision from the recorded checks, separately from performance gates."""


def status(complete, passed):
    return "FAIL" if not passed else "PASS" if complete else "UNTESTED"


def pressure(results, profile, jobs, expected):
    group = [s for s in results if s["profile"] == profile and s["competitors"] == jobs]
    cases = {(s["reader"], s["size"], s["storage"] if profile == "kvm" else None)
             for s in group}
    return (status(len(cases) == expected, all(s["status"] == "PASS" for s in group)),
            sorted({s["evidence"] for s in group}))


def lost_signals(traces, profile):
    """A later success cannot replace a slow repeat or a missing library size."""
    results = {}
    for name, rows in traces.items():
        actual = ("devvm" if "guest_offset_ms" in rows[0] else
                  "compose" if name.startswith("compose") else "demo")
        if actual == profile:
            sample = rows[-1]
            results[name] = sample["size"], sample["hint_loss"]["latency_ms"]["p95"]
    complete = {n for n, _ in results.values()} == {500, 5000}
    passed = all(value <= (1000 if n == 500 else 1500) for n, value in results.values())
    return status(complete, passed), sorted(results)


def default_launches(report, pins):
    """Audit omitted reader arguments against the process actually observed in each fixture."""
    from terminal_readers import DEFAULT_READER

    profiles = ("devvm", "demo", "compose")
    required = {(profile, size) for profile in profiles for size in (500, 5000)}
    seen = set()
    for label, command in report["default_launches"].items():
        profile, size = command["profile"], command["size"]
        if (profile, size) not in required or command["arguments"] != [str(size), "--read-only"]:
            raise ValueError("Unexpected default reader check")
        rows = report["read_only"][label]
        meta, sample = rows[-2:]
        if (sample.get("profile") != profile or meta["size"] != size or
                meta["reader"] != DEFAULT_READER or DEFAULT_READER != "companion" or
                meta["sha256"] != pins["swamp"]["reader"]["sha256"] or
                meta["writer_sha256"] != (pins["swamp"]["derivative"] if profile == "devvm"
                                           else pins["swamp"])["sha256"]):
            raise ValueError("Unexpected reader or writer in default launch")
        seen.add((profile, size))
    return sorted(required-seen)


def reader_results(report, coverage, pins):
    """Keep full-profile results and compatibility controls distinct without waiving a miss."""
    from terminal_readers import DEFAULT_READER

    def summarize(records):
        failed = [row for row in records if row["status"] == "FAIL"]
        pending = [row for row in records if row["status"] == "UNTESTED"]
        return dict(passed=sum(row["status"] == "PASS" for row in records),
                    failed=failed, untested=pending,
                    status=status(bool(records) and not pending, not failed))

    results = {name: summarize([row for row in coverage if row["reader"] == name])
               for name in ("companion", "session", "paged")}
    missing = [list(row) for row in default_launches(report, pins)]
    return dict(default=DEFAULT_READER, pin=pins["swamp"]["reader"]["version"],
                missing_default_probes=missing, qualification_by_reader=results,
                compatibility_only=["paged"], automatic_fallback=False)



def functional_matrix(report, pins):
    rows = []

    def add(requirement, result, *paths):
        rows.append(dict(requirement=requirement, status=result, evidence=list(paths)))

    tests = report["regressions"]
    exits = tests["exit"]

    def checked(title, cases, *extra, passed=True):
        names = cases.split()
        complete = all(name in exits and tests.get(name) for name in names)
        good = passed and not any(exits.get(name) for name in names)
        add(title, status(complete, good), *("regressions." + k for k in names), *extra)

    checked("Milestone 1 artwork, opening, cell layouts, progressive modes, keyboard, mouse, paste, suspend and cleanup",
            "visual framecheck animation capabilities pty_checks slow_link check_take",
            "regressions.exit.frames", passed=exits["frames"] == 0 and
            tests["framecheck"] == ["Counter({'cell': 198}) Counter()"])
    checked("Original backend falsifier with a pipe and PTY", "falsifier falsifier-pty",
            passed=not tests["falsifier"][0]["draw"] and tests["falsifier-pty"][0]["draw"])
    checked("Shared owner and catalog code, parity, invalidation, public dashboard and v1 compatibility",
            "tests py parity invalidate views500 views5000 cel",
            "regressions.repository_units", "regressions.compatibility", "regressions.dashboard",
            "regressions.populatedDemo", "diagnostics.sourceDelta",
            passed=tests["parity"] == [{"checks": 3105}] and
            len(tests["dashboard"]) == 4 and not any(tests["dashboard"].values()) and
            len(tests["compatibility"]) == 3 and not any(r["status"] for r in tests["compatibility"]) and
            {r["width"] for r in tests["populatedDemo"]} == {390, 1440} and
            tests["repository_units"]["failed"] == 0 and tests["repository_units"]["passed"] >= 423 and
            exits["check"] == 0 and len(report["diagnostics"].get("sourceDelta", {})) == 2)
    images = report["builds"]["native"]
    checks = tests["image_dashboard"]
    sealed = all(image["sealed_app_verified"] and image["qualification"] and
                 image["devvm"] == pins["devvm"]["version"] and image["lima"] == pins["lima"] and
                 image["ubuntu"] == pins["ubuntu"] for image in images.values())
    matching = len({(v["manifest"], v["runtime"]) for v in images.values()}) == 1
    sockets = all("Verified 23 generated units" in log and
                  any("private HTTP and chat sockets" in s for s in log if isinstance(s, str))
                  and not log[-1]["errors"] for log in checks.values())
    add("Sealed appliance, assigned service roles and sockets, dashboard and recovery checks",
        status(len(images) == 2 and checks.keys() == images.keys(), sealed and matching and sockets),
        "regressions.image_dashboard", "builds.native")
    checked("Private, versioned read subscriptions with bounded replies, cancellation, backpressure and cursor repair",
            "faults evidence", "src/owner/protocol.ts", "src/owner/service.ts")
    checked("Preserve drafts, cursor, filters, marks and selected identity through removal, page changes and reattachment",
            "visual faults navigation evidence", "recording.check")
    checked("Rapid search, resize storms, concurrent input, stream fragments and a long subscriber stall",
            "faults concurrent fragmented", "recording.writer.witness", "recording.check")
    checked("No catalog inventories or model calls caused by typing, navigation or marking",
            "navigation tests", "regressions.keys", "tests/terminal/reader_test.ts",
            passed=tests["keys_exit"] == 0)
    add("Four current and stale viewers leave all Swamp resources untouched",
        status(not report["read_only_missing"], True), "read_only", "tests/terminal/read_only.py",
        "regressions.measurements")
    gates = {s["gate"]: s for s in report["measured_gates"]}
    add("Every current reply has evidence from a reconciled, unexpired Swamp inventory",
        gates["current_evidence"]["status"], "measured_gates.current_evidence", "regressions.tests",
        "regressions.evidence", "regressions.expiry", "regressions.measurements",
        "tests/terminal/storage.py", "tests/terminal/reader_test.ts")
    checked("Missed, duplicated, out-of-order or unchanged hints cannot establish freshness",
            "tests evidence expiry paged measurements", "diagnostics.latest", "diagnostics.hint_loss",
            "tests/terminal/reader_test.ts",
            passed=all(r["notice_requires_page"] and r["late_sample_ignored"] and r["restored"]
                       for r in tests["evidence"]))
    control, queued, observer = tests["queued_input"]
    add("No skipped edits with uniformly spaced input in the local PTY control",
        status([r["mode"] for r in (control, queued, observer)] == ["normal", "input", "observer"]
               and control["echo_ms"]["n"] >= 1000, control["final_draft"] and
               not (control["dropped_frames"] or control["missed_inputs"] or control["timeouts"])),
        "regressions.queued_input", "tests/terminal/queued_input.py")
    recording = report["recording"]
    checked("Two live terminals share one service in an unedited recording with a real fixture writer and clean shells",
            "durable", "recording.check", "recording.writer", "recording.realtime_s",
            "recording.panes", "recording.panes_realtime_s",
            passed=tests["durable"] == recording["check"] and
            recording["panes_realtime_s"] >= recording["check"]["seconds"] and
            all(k in recording["panes"] for k in ("editing","batch","Historical","stale",
                                                   "reopened","single","reconciled","tty modes")) and
            recording["realtime_s"] >= recording["check"]["seconds"])
    builds = report["builds"]["companion"]
    pin = pins["swamp"]["reader"]
    add("Reproducible local reader and the original official and native pins",
        status(len(builds) >= 2, all(s["sha256"] == pin["sha256"] and
                                   s["sourceArchiveSha256"] == pin["sourceArchiveSha256"]
                                   for s in builds.values()) and
               "| 0 failed |" in tests["reader4_tests"] and
               "| 0 failed |" in tests["unit-derivative-final"][0]),
        "builds.companion", "regressions.unit-derivative-final", "regressions.reader4_tests",
        "deploy/devvm/pins.json", "builds.native", "builds.compose")
    add("All three default launchers use the pinned Swamp query session and retain their original writer",
        status(not default_launches(report, pins), True), "default_launches", "read_only",
        "tests/terminal/terminal_readers.py", "regressions.measurements")
    labels = {"devvm": "DevVM", "kvm": "KVM", "compose": "Compose", "demo": "the demo",
              "double": "the simulated reader"}
    for jobs in (0, 4):
        for profile, count in (("demo", 6), ("compose", 4), ("devvm", 4), ("double", 2), ("kvm", 4)):
            result, names = pressure(report["scheduling_results"], profile, jobs, count)
            add(f"Launch, echo, typing and restoration limits for {labels[profile]} with {jobs} CPU competitors",
                result, "scheduling_results", *names)
    if "ssh_contention" in report["diagnostics"]:
        from ssh_pressure import score
        for jobs in (0,4):
            result,names = score(report["diagnostics"]["ssh_contention"], jobs)
            add(f"Both SSH links with the default Compose reader and {jobs} CPU competitors at 5,000 titles",
                result, "diagnostics.ssh_contention", "tests/terminal/ssh_pressure.py", *names)
    for profile in ("demo", "compose", "devvm"):
        result, names = lost_signals(report["diagnostics"]["hint_loss"], profile)
        add("Durable update limit after suppressing both the notice and the companion hint in " + labels[profile],
            result, "diagnostics.hint_loss", *names)
    add("Process costs, authentication in the companion, projection, targeted reads, GC, index and cell timings",
        status(not report["diagnostics_missing"], True), "diagnostics", "diagnostics_missing")
    return rows

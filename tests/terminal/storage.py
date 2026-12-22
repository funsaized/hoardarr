"""Run a real CLI against a fresh, offline synthetic catalog only."""
import argparse
import base64
import collections
import contextlib
import copy
import multiprocessing
import hashlib
import json
import os
from pathlib import Path
import shutil
import select
import socket
import subprocess as sp
import sys
import tempfile
import time
import re

from shared import Library, ROOT, clock
from benchmark import bench, quantiles
from terminal_readers import reader_argument, verify_reader

sys.path.insert(0, str(ROOT / "tests/owner_perf"))
from native import PIXEL


def digest(path):
    with open(path, "rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


PAGED_HEAP = {"compact": "--optimize-for-size", "growth": "--heap-growing-percent=40"}


def service_flags(reader, paged_heap=None, trace=False):
    """V8 options for the service process only. Never set DENO_V8_FLAGS on its children."""
    flags = [] if reader == "paged" else ["--optimize-for-size"]
    if paged_heap is not None:
        if reader != "paged" or paged_heap not in PAGED_HEAP:
            raise ValueError("Unexpected heap control")
        flags.append(PAGED_HEAP[paged_heap])
    if trace:
        flags.append("--trace-gc-nvp")
    return ["--v8-flags=" + ",".join(flags)] if flags else []


def runtime_sources():
    """Bind every CLI result to the complete owner worker and terminal sources."""
    names = {"src/query_session.ts","src/owner_trace.ts","src/swamp.ts",
             "terminal/hoardarr","terminal/light.json","tests/owner_perf/seed.ts",
             "tests/terminal/storage_writer.ts","tests/terminal/storage_server.ts",
             "tests/terminal/serve_fixture.ts","tests/terminal/compare_readers.ts"}
    for pattern in ("src/owner/*.ts","terminal/*.mjs"):
        names.update(str(path.relative_to(ROOT)) for path in ROOT.glob(pattern))
    return {name:digest(ROOT/name) for name in sorted(names)}


def clock_sample():
    # Bracket CLOCK_REALTIME with CLOCK_MONOTONIC on the same machine.
    while True:
        start = clock()
        wall = time.time()
        end = clock()
        if end - start < .0002:
            return wall, wall - (start + end) / 2, (end - start) / 2


def committed(stamp, samples):
    """Map the writer's unmodified Date.now() to the PTY's monotonic clock."""
    written = stamp / 1000
    # The integer stamp describes a 1 ms interval. Refuse both a discontinuity
    # across it and a repeated wall-clock timestamp after a backwards jump.
    pairs = [(a,b) for a,b in zip(samples,samples[1:]) if a[0] <= written+.001 and b[0]>=written]
    if not pairs:
        raise ValueError("No clock samples bracket the writer timestamp")
    points = [p for pair in pairs for p in pair]
    low = min(offset-error for _,offset,error in points)
    high = max(offset+error for _,offset,error in points)
    if high-low >= .002 or any(b[0]-a[0] > .2 for a,b in pairs):
        raise ValueError("Uncertain writer clock at commit")
    # Keep the lower millisecond boundary. This never subtracts the CLI
    # report time or treats the notification as the completion of a write.
    return written-(low+high)/2, [round(1000*v,4) for v in (
        high-low, samples[-1][1]-samples[0][1], max(b[0]-a[0] for a,b in pairs))]


def audit(events, *, paged=False):
    """Every outgoing current window needs a reconciled, in-lease observation.

    A retry may publish a new reading of the same revision. Neither a hint
    nor a notice creates a proof. Keep only numeric timings and counts.
    """
    observations = {}
    ages = []
    inventories = []
    reconciled = None
    published = floor = 0
    required = 2 if paged else 1
    recent = collections.deque(maxlen=20)

    def reject(reason):
        # Preserve the cause even after the isolated guest destroys the fixture.
        # No correlation IDs, input text or other free-form values.
        raise ValueError(reason + " " + json.dumps(list(recent),separators=(",",":")))

    for event in events:
        stage = event["stage"]
        if stage not in ("inventory","reconcile","publish","discard","failure","startup","worker",
                         "revoke","notice","write","operation","conflict","evidence"):
            continue
        recent.append(dict(stage=stage, **{key:event[key] for key in
                           ("at","observed","generation","rows","depth")
                           if type(event.get(key)) is int}))
        if stage in ("inventory","reconcile","publish"):
            keys = ("observed","generation","rows")
            identity = tuple(event.get(k) for k in keys)
            if not all(type(num) is int and num >= 0 for num in identity):
                reject("Incomplete observation")
        if stage == "inventory":
            # The second CLI pass can see an insertion or deletion. Only a
            # discard may follow that disagreement, never a reconciliation.
            if len(inventories) >= required:
                reject("Extra inventory without a discard")
            inventories.append((event["at"],identity))
            reconciled = None
        elif stage == "reconcile":
            if len(inventories) != required or any(item != identity for _,item in inventories):
                reject("Reconciliation without a matching inventory")
            times = [event["observed"], *(at for at,_ in inventories), event["at"]]
            if times != sorted(times):
                reject("Clock reversal during reconciliation")
            reconciled = (event["at"],identity)
            inventories.clear()
        elif stage == "publish":
            observed = event["observed"]
            if reconciled is None or identity != reconciled[1]:
                reject("Publication without a matching reconciliation")
            if event["at"] < reconciled[0]:
                reject("Clock reversal before publication")
            if event["at"] - observed >= 20000:
                reject("Expired publication")
            if event["generation"] < floor:
                reject("Publication superseded by a write")
            observations[observed] = event["at"]
            reconciled = None
            published += 1
        elif stage == "discard" or (stage == "failure" and "depth" in event):
            # A checkpoint save can fail separately from the source read.
            reconciled = None
            inventories.clear()
        elif stage in ("startup", "worker", "revoke", "notice", "write", "operation", "conflict"):
            observations.clear()
            if stage in ("startup","worker"):
                reconciled = None
                inventories.clear()
                floor = 0
            elif stage in ("write","operation","conflict"):
                floor = max(floor, event["generation"])
        elif stage == "evidence":
            age = event["at"] - event["observed"]
            at = observations.get(event["observed"])
            if at is None or at > event["at"] or not 0 <= age < 20000:
                reject("No valid publication for current reply")
            ages.append(age)
    if not ages:
        reject("No measured current replies")
    return dict(confirmed=published, current=len(ages), age_ms=quantiles(ages),
                matched=["observed","generation","rows"],inventories_per_read=required)


def offline(args):
    # Read-only host mount lets Swamp verify its own login locally. Do not
    # import the login into a fixture, export it to a VM or contact a server.
    with contextlib.ExitStack() as stack:
        directory = stack.enter_context(tempfile.TemporaryDirectory(prefix="terminal-qa-", dir="/tmp"))
        root = Path(directory)
        config = os.getenv("SWAMP_CONFIG_DIR") or (
            Path(os.getenv("XDG_CONFIG_HOME", Path.home()/".config")) / "swamp")
        env = dict(PATH=os.environ["PATH"], LANG="C.UTF-8", HOME=directory,
                   TMPDIR=directory, SWAMP_CONFIG_DIR=str(config),
                   SWAMP_HOME=str(root / "cache"), DENO_DIR=str(root / "cache/deno-cache"),
                   SWAMP_NO_UPDATE_CHECK="1", SWAMP_NO_INBOX_NOTICE="1",
                   SWAMP_NO_TELEMETRY="1", DENO_NO_UPDATE_CHECK="1")
        for part in ("dl", "npm"):
            shutil.copytree(args.cache / part, Path(env["DENO_DIR"]) / part)
        command = ["bwrap", "--unshare-net", "--die-with-parent", "--ro-bind", "/", "/",
                   "--proc", "/proc", "--dev", "/dev", "--bind", directory, directory]
        if args.idle_seconds or args.cpu_check:
            env["XDG_RUNTIME_DIR"] = f"/run/user/{os.getuid()}"
        if args.idle_seconds:
            for viewers in (0, 1, 4):
                runtime = stack.enter_context(tempfile.TemporaryDirectory(prefix="terminal-idle-", dir="/tmp"))
                command.extend(["--bind", runtime, runtime])
                env[f"FIXTURE_RUNTIME_{viewers}"] = runtime
        command += [
                   "--chdir", directory, "--", sys.executable, str(Path(__file__).resolve()),
                   str(args.size), args.reader, "--derivative", str(args.derivative.resolve()),
                   "--idle-seconds", str(args.idle_seconds),
                   "--launches", str(args.launches), "--updates", str(args.updates), "--inside"]
        if args.profile:
            command.extend(["--profile","--cycles",str(args.cycles)])
        if args.paged_heap:
            command.extend(["--paged-heap",args.paged_heap])
        if args.components:
            command.append("--components")
        if args.hint_loss:
            command.append("--hint-loss")
        if args.label_changes:
            command.append("--label-changes")
        if args.latest:
            command.append("--latest")
        if args.read_only:
            command.append("--read-only")
        if args.stability is not None:
            command.extend(["--stability",str(args.stability)])
        if args.memory:
            command.append("--memory")
        if args.cpu_check:
            command.append("--cpu-check")
        if args.idle_viewers is not None:
            command.extend(["--idle-viewers", str(args.idle_viewers)])
        if args.recovery:
            command.append("--recovery")
        if args.revisions:
            command.append("--revisions")
        if args.outages:
            command.append("--outages")
        if args.returns:
            command.append("--returns")
        if args.suite:
            command.append("--suite")
        if args.delta:
            command.append("--delta")
        if args.ssh:
            command.append("--ssh")
        if args.interactions:
            command.append("--interactions")
        if args.clients:
            command.append("--clients")
        if args.presentation:
            command.append("--presentation")
        if args.record:
            command.extend(["--record","shared.cast"])
        if args.interactive:
            command.append("--interactive")
        if args.companion:
            command.extend(["--companion", str(args.companion.resolve())])
        sp.run(command, env=env, check=True)
        if args.record:
            # The namespace can write only its disposable directory. Export
            # the original PTY stream as a new file after a successful run.
            with (root/"shared.cast").open("rb") as src, args.record.open("xb") as dst:
                shutil.copyfileobj(src,dst)


class Storage(Library):
    def __init__(self, args):
        self.root = Path.cwd()
        assert self.root.parent == Path("/tmp") and self.root.name.startswith("terminal-qa-")
        assert self.root.stat().st_mode & 0o777 == 0o700
        assert {name for _, name in socket.if_nameindex()} <= {"lo"}
        assert os.getuid() != 0 and not (self.root / "control").exists()
        self.socket = str(self.root / "read.sock")
        self.reader = args.reader
        self.diagnostic = args.profile
        self.paged_heap = getattr(args, "paged_heap", None)
        self.server = None
        self.commits = []
        self.percent = 75
        self.deno = ["deno", "run", "--cached-only", "--frozen-lockfile",
                     "--config", str(ROOT / "deno.json"), "-A"]
        swamp = json.loads((ROOT / "deploy/devvm/pins.json").read_text())["swamp"]
        pinned = swamp["derivative"]
        assert digest(args.derivative) == pinned["sha256"]
        native = getattr(args, "persistent", None)
        if native:
            # Match owner_perf/guest.sh. The sealed native dependency cache
            # contains the application, not test-only CEL process doubles.
            self.deno = ["deno", "run", "--cached-only", "--no-config", "-A"]
        official = str(getattr(args, "official", None) or shutil.which("swamp"))
        assert digest(official) == swamp["sha256"], "Use the pinned Compose Swamp"
        self.executable = str(args.derivative) if self.reader == "session" else official
        writer = self.executable
        if native:
            assert self.reader != "paged" and os.path.ismount("/") and native.is_dir()
            writer = str(args.derivative)
        if self.reader == "companion":
            pinned = swamp["reader"]
            verify_reader(self.reader, args.companion, pinned["sha256"], digest)
            self.executable = str(args.companion)
        self.session_path = self.executable if self.reader == "companion" else str(args.derivative)
        self.official = official
        self.profile = dict(reader=self.reader, size=args.size, sha256=digest(self.executable),
                            writer_sha256=digest(writer),
                            storage="DevVM durable 9p" if native else "local demo",
                            official_sha256=digest(official),
                            pinned=(swamp if self.reader=="paged" else pinned)["version"], official=sp.check_output(
                                [official, "--version"], text=True).strip())
        self.profile.update(load=os.getloadavg(), driver_cpus=sorted(os.sched_getaffinity(0)),
                            kernel=os.uname().release, seed=1473121,
                            starting_resources=1891 if args.size==500 else 13323,
                            time_utc=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                            binaries={cmd:digest(shutil.which(cmd)) for cmd in ("deno","node")},
                            sources=runtime_sources())
        if self.paged_heap:
            self.profile["diagnostic_service_flags"] = [PAGED_HEAP[self.paged_heap]]
        self.control = self.root / "control"
        self.env = dict(os.environ, HOARDARR_SWAMP=writer)
        self.revisions = getattr(args, "revisions", False)
        if self.revisions:
            self.env["TERMINAL_TEST_REVISIONS"] = "1"
            self.profile["writer_counter_ms"] = 200
            with (self.root/"commits").open("x") as f:
                f.write("0")
        sp.run([writer, "repo", "init", self.control, "--no-vault", "--tool", "none",
                "--json"], stdout=sp.DEVNULL, env=self.env, check=True)
        if native and not getattr(args,"import_seed",False):
            for command in (["setup", "filesystem", "--path", str(native / "datastore")],
                            ["config", "migrate"]):
                sp.run([writer,"datastore",*command,"--json"], stdout=sp.DEVNULL,
                       env=self.env,cwd=self.control,check=True)
        sp.run(self.deno + [(ROOT / "cli/main.ts").resolve(strict=True), "init", "--profile", "demo", "--no-pull",
                            "--dir", self.control, "--json"], stdout=sp.DEVNULL, env=self.env, check=True)
        pixel = self.root / "pixel.jpg"
        pixel.write_bytes(base64.b64decode(PIXEL))
        sp.run(self.deno + [ROOT / "tests/owner_perf/seed.ts", self.control, str(args.size),
                            "1797629400000", pixel], stdout=sys.stderr, env=self.env, check=True)
        if native and getattr(args,"import_seed",False):
            from seed_import import import_seed, verify_seed
            self.profile["seed_import"]=import_seed(args,self.deno,ROOT,self.control,self.env)
        self.writer = sp.Popen(self.deno + [ROOT / "tests/terminal/storage_writer.ts", str(args.size), official, self.session_path],
                               env=self.env, stdin=sp.PIPE, stdout=sp.PIPE, text=True)
        self.profile["comparison"] = json.loads(self.writer.stdout.readline())
        if "seed_import" in self.profile:
            verify_seed(self.profile["seed_import"],self.profile["comparison"])
        self.trace = self.root / "trace"
        self.log = self.trace.open("wb")
        self.gc = (self.root / "gc").open("wb") if args.profile else None

    def start(self):
        env = dict(self.env, HOARDARR_OWNER_TRACE="1")
        t = clock()
        # Leave space for the Swamp child while rebuilding the in-memory indexes.
        flags = service_flags(self.reader, self.paged_heap, self.diagnostic)
        service = self.deno + flags + [ROOT / "tests/terminal/storage_server.ts"]
        self.server = sp.Popen(service + [self.reader, self.root, self.session_path],
                               stdin=sp.PIPE, stdout=self.gc or sp.PIPE,
                               stderr=self.log, env=env)
        if self.diagnostic:
            while "Ready " not in (self.root / "gc").read_text():
                assert self.server.poll() is None and clock() - t < 10
                time.sleep(.005)
        else:
            assert self.server.stdout.readline().startswith(b"Ready")
        if self.percent != 75:
            self.sample(self.percent)
        return t

    def reads(self):
        counts = collections.Counter()
        for line in self.trace.read_text().splitlines():
            if not line.startswith('{"perf":'):
                continue
            event = json.loads(line)
            if event["stage"] == "launch":
                counts["processes"] += event.get("children", 0)
            if event["stage"] in ("inventory", "hint", "history", "settle", "compare", "decode", "target", "page",
                                  "discard", "failure", "notice", "transfer", "publish", "socket",
                                  "overflow", "subscribe"):
                counts[event["stage"]] += 1
            if event["stage"] == "socket":
                counts["socket_bytes"] += event["bytes"]
        return counts

    def evidence(self):
        with self.trace.open() as log:
            events = (json.loads(line) for line in log if line.startswith('{"perf":'))
            return audit(events,paged=self.reader=="paged")

    def propagation(self, samples):
        """Relative milliseconds. Match trace intervals, never infer the commit from the notice."""
        events = [json.loads(line) for line in self.trace.read_text().splitlines()
                  if line.startswith('{"perf":')]
        stages = ["notice", "inventory", "target", "reconcile", "publish", "serialize", "socket"]
        rows = []
        assert len(self.commits) == len(samples)
        cursor = 0
        for (kind, cut, start, written, ack, cells, output), (wall, correction) in zip(samples, self.commits):
            while cursor < len(events) and events[cursor]["at"] < wall - 1:
                cursor += 1
            last = {}
            for i in range(cursor, len(events)):
                event = events[i]
                elapsed = event["at"] - wall
                if elapsed > max(cells, ack) - written + 2:
                    break
                if event["stage"] == "notice" or elapsed <= cells - written + 2:
                    last[event["stage"]] = elapsed
            rows.append([kind, cut, *[last.get(k) for k in stages],
                         round(output-written, 3), round(cells-written, 3), *correction])
        return dict(fields=["kind", "cut", *stages, "pty_read", "cells", "clock_span_ms",
                            "batch_clock_delta_ms","bracket_ms"],
                    reference="last fixture write, latest stage in interval, null if absent",
                    samples=rows)

    def update(self, *, notify=True, **change):
        samples = [clock_sample()]
        print(json.dumps(change), file=self.writer.stdin, flush=True)
        while not select.select([self.writer.stdout], [], [], .025)[0]:
            samples.append(clock_sample())
        stamp = json.loads(self.writer.stdout.readline())["written"]
        samples.append(clock_sample())
        written, bounds = committed(stamp, samples)
        self.commits.append((stamp, bounds))
        signal = "changed"
        if self.revisions:
            # Outside the catalog, publish the data-free high-water mark as
            # a separate signal even when the immediate notice is dropped.
            seq = str(len(self.commits))
            counter = self.root / "next-commit"
            with counter.open("x") as f:
                f.write(seq)
            counter.replace(self.root/"commits")
            signal += " "+seq
        if notify:
            self.server.stdin.write((signal+"\n").encode())
            self.server.stdin.flush()
        return written

    def close(self):
        self.stop()
        self.writer.stdin.close()
        # Independent direct + paged 9p oracles can take minutes. The
        # service, PTY and source deadlines are separate from this teardown.
        self.writer.wait(timeout=1200)
        final = self.writer.stdout.read().strip()
        if final:
            self.profile["comparison_after"] = json.loads(final)
        self.writer.stdout.close()
        self.log.close()
        if self.gc:
            self.gc.close()
        assert self.writer.returncode == 0

    def measure_idle(self, viewers, seconds, scoped=True):
        # Share the immutable seed. Each service owns a private socket, trace and checkpoint.
        from idle import idle
        instance = copy.copy(self)
        instance.root = Path(os.environ[f"FIXTURE_RUNTIME_{viewers}"])
        instance.socket = str(instance.root / "read.sock")
        instance.trace = instance.root / "trace"
        with instance.trace.open("xb") as instance.log:
            try:
                result = idle(instance, viewers, seconds, scoped=scoped)
                return dict(size=self.profile["size"], reader=self.reader,
                            evidence=instance.evidence(), **result)
            finally:
                instance.stop()

    def suite(self, launches, updates, seconds, profile, scoped=True):
        """One expensive fresh seed. Never overlap idle, active and recovery trials."""
        from recovery import measured
        size = self.profile["size"]
        with self:
            if seconds:
                for viewers in (0, 1, 4):
                    print(json.dumps(self.measure_idle(viewers, seconds, scoped)), flush=True)
            run = bench(size, launches, updates, 60, self.reader, fixture=self, managed=True)
            run["profile"] = profile
            print(json.dumps(run), flush=True)
            self.stop()
            before = self.reads()
            result = measured(self, updates)
            result["reads"] = self.reads() - before
            result["cumulative_evidence"] = self.evidence()
            print(json.dumps(dict(result, size=size)), flush=True)
        print(json.dumps(dict(size=size, reader=self.reader,
                              comparison_after=self.profile["comparison_after"])), flush=True)

    def clients(self, launches, peer=None):
        """Use one fresh seed for SSH, the complete opening and concurrent navigation."""
        with self:
            result = self.client_measurements(launches, peer)
        print(json.dumps(dict(**result, comparison_after=self.profile["comparison_after"])), flush=True)

    def client_measurements(self, launches, peer=None):
        from ssh import measure as encrypted
        from startup import measure, opening
        from navigation import census, panels, time_keys
        from parallel import exercise
        from recovery import check
        size = self.profile["size"]
        encrypted(self, size, 1000, 60, peer=peer)
        print(json.dumps(measure(size, launches, self)), flush=True)
        print(json.dumps(dict(size=size, reader=self.reader,
                              opening=opening(self, launches))), flush=True)
        assert check(self)["items"][0]["key"] == "m-1"
        pages = census(self, size)
        navigation = dict(**panels(self), **time_keys(self, burst=False))
        stress = exercise(self, running=True)
        return dict(reader=self.reader, size=size, rows=pages, navigation=navigation,
                    stress=stress, reads=self.reads(), evidence=self.evidence())

    def costs(self, cycles=3):
        """Diagnostic only. Include V8 pauses and nested intervals, never CLI output."""
        from shared import Take
        from benchmark import metrics, paint, renderer_private
        times = collections.defaultdict(list)
        memory = []
        def sample_memory(completed):
            # Sample between writes, after observing the real cells. This
            # supplements the separate sampler that measures in-flight peaks.
            parts = []
            _, private = metrics(self.server.pid, parts=parts)
            memory.append(dict(pairs=completed,private_KiB=private,parts_KiB=parts,
                               reader_KiB=renderer_private(self.server.pid)
                               if self.reader != "paged" else {}))
        for _ in range(5):
            for label, cmd in (("version", ["--version"]),
                               ("authorized_empty", ["data", "query", "false", "--select", "id", "--json"])):
                t = clock()
                output = sp.run([self.executable, *cmd], cwd=self.control, stdout=sp.DEVNULL,
                                stderr=sp.PIPE, env=dict(os.environ, SWAMP_DATA_TIMINGS="1"), check=True)
                times[label].append(round(1000*(clock()-t), 3))
                for line in output.stderr.splitlines():
                    if line.startswith(b'{"authGateMs":'):
                        times["auth_gate"].append(json.loads(line)["authGateMs"])
        t = self.start()
        p = Take()
        def trace():
            raw = self.trace.read_text()
            events = [json.loads(line) for line in raw.splitlines() if line.startswith('{"perf":')]
            return events, [float(x) for x in re.findall(r'(?:\bpause=|"pause":)([\d.]+)', (self.root / "gc").read_text())]
        def idle_probe():
            def counters():
                pid = self.server.pid
                ticks, private = metrics(pid)
                own = Path(f"/proc/{pid}/stat").read_text().rsplit(")",1)[1].split()
                return (ticks, sum(map(int,own[11:13])), private)

            start = self.trace.stat().st_size
            _, before_gc = trace()
            a = counters()
            began = clock()
            p.hold(32)
            b = counters()
            seconds = clock()-began
            scale = 100/os.sysconf("SC_CLK_TCK")/seconds
            with self.trace.open("rb") as stream:
                stream.seek(start)
                intervals = collections.defaultdict(list)
                for line in stream:
                    if line.startswith(b'{"perf":'):
                        ev = json.loads(line)
                        intervals[ev["stage"]].append(ev["ms"])
            _, pauses = trace()
            return dict(seconds=seconds, cpu_percent=scale*(b[0]-a[0]),
                        service_cpu_percent=scale*(b[1]-a[1]),
                        children_cpu_percent=scale*((b[0]-a[0])-(b[1]-a[1])),
                        private_KiB=b[2], service_gc_ms=sum(pauses[len(before_gc):]),
                        intervals_ms={k:quantiles(v) for k,v in intervals.items()})
        try:
            p.key(self.launch()+"\r", .02)
            p.wait("Current", 30)
            p.wait("Archive 2")
            times["cold"] = (clock()-t)*1000
            baseline = idle_probe()
            sample_memory(0)
            for i in range(cycles):
                for label, n in (("single", 111+i), ("burst", 221+i)):
                    _, t, ack, end = paint(self,p,label,n)
                    times[label+"_ack_after_write"].append(round((ack-t)*1000, 3))
                    times[label].append(round((end-t)*1000, 3))
                    events, _ = trace()
                    publish = max(e["at"] for e in events if e["stage"]=="publish")
                    times["publish_to_cells"].append(round(time.time()*1000-publish-(clock()-end)*1000,3))
                if not (i+1)%5 or i+1==cycles:
                    sample_memory(i+1)
                if not (i+1)%10:
                    print("profile cycles",i+1,file=sys.stderr,flush=True)
            after = idle_probe()
            events, pauses = trace()
            return dict(times_ms=times, idle_cpu=after["cpu_percent"], private_KiB=after["private_KiB"],
                        gc_pauses_ms=pauses, baseline=baseline, after=after, cycles=cycles, memory=memory,
                        evidence=self.evidence(), reads=self.reads(),
                        spans=[e for e in events if e["stage"]!="loop"])
        finally:
            p.key("\x04")
            p.shell()
            p.close()


def idle_arm(viewers):
    # Fork before creating PTYs. The parent alone owns and closes the writer.
    return storage.measure_idle(viewers, args.idle_seconds)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("size", type=int, choices=[500, 5000])
    reader_argument(parser, "demo")
    parser.add_argument("--companion", type=Path)
    parser.add_argument("--derivative", type=Path, required=True)
    parser.add_argument("--cache", type=Path)
    parser.add_argument("--profile", action="store_true")
    parser.add_argument("--paged-heap", choices=PAGED_HEAP,
                        help="Compare service heap policies in a separate active paged trial")
    parser.add_argument("--components", action="store_true",
                        help="Profile official CLI operations or fresh session launches and inventories")
    parser.add_argument("--read-only", action="store_true",
                        help="Check all Swamp resource IDs before and after four current and stale clients")
    parser.add_argument("--stability", type=int, choices=(0,4), metavar="WORKERS",
                        help="Measure paired restarted and warm launches with 0 or 4 CPU competitors")
    parser.add_argument("--memory", action="store_true",
                        help="Attribute private pages as a second session opens and closes")
    parser.add_argument("--cpu-check", action="store_true",
                        help="Compare active process-tree CPU with cgroup v2 across child exits")
    parser.add_argument("--cycles", type=int, default=3, choices=range(1,101), metavar="1..100",
                        help="Number of change pairs between the two diagnostic idle samples")
    parser.add_argument("--recovery", action="store_true")
    parser.add_argument("--hint-loss", action="store_true",
                        help="Hold the companion hint constant and suppress all writer notices")
    parser.add_argument("--latest", action="store_true",
                        help="Measure the native session's newest-ID query when no tracker is present")
    parser.add_argument("--revisions", action="store_true",
                        help="Add an independent test-writer sequence to the recovery probe")
    parser.add_argument("--outages", action="store_true",
                        help="Hold the fixture reader offline through expiry for each trial")
    parser.add_argument("--returns", action="store_true",
                        help="Reopen parked drafts after at least 90 s and 10 min, with one restart per user")
    parser.add_argument("--suite", action="store_true",
                        help="Measure optional idles, launches, updates and recovery on one seed")
    parser.add_argument("--delta", action="store_true")
    parser.add_argument("--ssh", action="store_true", help="Measure actual encrypted PTYs on a warm seed")
    parser.add_argument("--clients", action="store_true",
                        help="Run SSH, presentation and interaction checks on a single fresh seed")
    parser.add_argument("--interactions", action="store_true",
                        help="Census every page, navigate, then stall one of four live viewers")
    parser.add_argument("--presentation", action="store_true",
                        help="Type throughout cold startup and measure the full warm animation")
    parser.add_argument("--record", type=Path,
                        help="Capture a new 5,000-title two-pane take from the real companion")
    parser.add_argument("--interactive", action="store_true", help="Keep a fresh, read-only demo open until Enter")
    parser.add_argument("--launches", type=int, default=30)
    parser.add_argument("--label-changes", action="store_true",
                        help="Check external label edits and recreation in a new offline seed")
    parser.add_argument("--updates", type=int, default=100)
    parser.add_argument("--idle-seconds", type=int, default=0,
                        help="Measure independent 0/1/4-viewer scopes instead of launch and update trials")
    parser.add_argument("--idle-viewers", type=int, choices=(0,1,4),
                        help="Run one idle control on a private copy of the session executable")
    parser.add_argument("--inside", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.reader == "companion" and args.companion is None:
        parser.error("Supply --companion for the default Swamp session or select an explicit reader")
    if sum(map(bool,(args.suite or args.idle_seconds,args.recovery,args.outages,args.returns,args.profile,args.components,args.read_only,args.delta,args.ssh,
                     args.interactions,args.clients,args.interactive,args.presentation,args.record,
                     args.stability is not None,args.memory,args.cpu_check,args.hint_loss,args.latest,args.paged_heap,
                     args.label_changes)))>1:
        parser.error("Select one measurement mode")
    if args.paged_heap and args.reader != "paged":
        parser.error("Use --paged-heap with the paged reader only")
    if args.idle_viewers is not None and (not args.idle_seconds or args.suite):
        parser.error("Use --idle-viewers only with a separate --idle-seconds measurement")
    if (args.memory or args.idle_viewers is not None) and args.reader == "paged":
        parser.error("The memory controls require a persistent query session")
    if args.revisions and not args.recovery:
        parser.error("Use --revisions with --recovery, separately from the bare CLI test")
    if args.hint_loss and args.reader != "companion":
        parser.error("The hint-loss diagnostic requires the companion reader")
    if args.latest and args.reader != "session":
        parser.error("Use the session reader to probe the newest resource ID")
    if args.record and (args.size!=5000 or args.reader!="companion" or args.record.exists()):
        parser.error("Use 5000 companion and a new recording filename")
    if min(args.launches, args.updates) < 1 or args.idle_seconds < 0 or os.getuid() == 0:
        parser.error("Use positive sample counts and a non-root account")
    if not args.inside:
        if not args.cache:
            parser.error("Supply the offline Deno compiler cache")
        offline(args)
    else:
        storage = Storage(args)
        print(json.dumps(storage.profile), flush=True)
        if args.suite:
            storage.suite(args.launches, args.updates, args.idle_seconds,
                          "offline Swamp demo, Linux PTY 80x24 xterm-256color C.UTF-8")
        elif args.label_changes:
            from label_changes import exercise
            with storage:
                print(json.dumps(exercise(storage)),flush=True)
        elif args.components:
            from components import measure, sessions
            with storage:
                counters = (measure if args.reader=="paged" else sessions)(storage,args.updates)
            print(json.dumps(dict(size=args.size,reader=args.reader,components=counters)),flush=True)
        elif args.hint_loss:
            from hint_loss import probe
            probe(storage,args.updates)
        elif args.latest:
            from components import latest
            with storage:
                result = latest(storage,args.updates)
            print(json.dumps(dict(size=args.size,reader=args.reader,latest=result,
                                  comparison_after=storage.profile["comparison_after"])),flush=True)
        elif args.read_only:
            from read_only import probe
            probe(storage,"demo")
        elif args.clients:
            storage.clients(args.launches)
        elif args.stability is not None:
            from stability import competition, measure
            with storage, competition(args.stability):
                result = measure(args.size, args.launches, args.stability, fixture=storage)
                print(json.dumps(dict(result,evidence=storage.evidence(),reads=storage.reads())),flush=True)
        elif args.cpu_check:
            from footprint import cpu_check
            with storage:
                result = cpu_check(storage, args.updates)
            print(json.dumps(dict(result, comparison_after=storage.profile["comparison_after"])), flush=True)
        elif args.memory or args.idle_viewers is not None:
            from footprint import isolate, measure
            from read_only import inventory_probe
            with storage:
                isolate(storage)
                census = inventory_probe(storage)
                before, count, _ = census()
                result = measure(storage) if args.memory else idle_arm(args.idle_viewers)
                storage.stop()
                after, _, _ = census()
                assert not storage.commits and before == after
            print(json.dumps(dict(result, isolated_image=True, before=before, after=after,
                                  resources=count, writer_commands=len(storage.commits))), flush=True)
        elif args.returns:
            from returns import measure
            with storage:
                result = measure(storage,args.size,args.updates)
            print(json.dumps(dict(result,evidence=storage.evidence(),reads=storage.reads(),
                                  comparison_after=storage.profile["comparison_after"])), flush=True)
        elif args.outages:
            from expiry import outages
            with storage:
                print(json.dumps(outages(storage,args.updates)),flush=True)
        elif args.ssh:
            from ssh import measure
            with storage:
                measure(storage,args.size,1000,60)
        elif args.presentation:
            from startup import measure, opening
            with storage:
                result = measure(args.size,args.launches,storage)
                result["evidence"] = storage.evidence()
                print(json.dumps(result, allow_nan=False),flush=True)
                art = opening(storage, args.launches)
                print(json.dumps(dict(reader=args.reader,size=args.size,opening=art,
                                      reads=storage.reads(),evidence=storage.evidence())),flush=True)
        elif args.record:
            from record_shared import record
            from shared import Take
            from recovery import check
            assert args.record == Path("shared.cast")
            with storage:
                storage.start()
                assert check(storage)["items"][0]["key"] == "m-1"
                p = Take(args.record, "Hoardarr · Two viewers on one Swamp library")
                try:
                    witness = record(storage,p,True,True,True,durable=True)
                finally:
                    p.close()
            assert len(storage.commits)==3
            print(json.dumps(dict(reader=args.reader,size=args.size,sha256=digest(args.record),
                                  writes=[250,1,1],reads=storage.reads(),evidence=storage.evidence(),
                                  witness=witness,
                                  comparison_after=storage.profile["comparison_after"])),flush=True)
        elif args.interactions:
            from navigation import census, panels, time_keys
            from parallel import exercise
            from recovery import check
            with storage:
                storage.start()
                assert check(storage)["items"][0]["key"] == "m-1"
                pages = census(storage, args.size)
                navigation = dict(**panels(storage), **time_keys(storage, burst=False))
                stress = exercise(storage, running=True)
            print(json.dumps(dict(reader=args.reader, size=args.size, rows=pages,
                                  navigation=navigation, stress=stress, reads=storage.reads(),
                                  evidence=storage.evidence(),
                                  comparison_after=storage.profile["comparison_after"])),flush=True)
        elif args.interactive:
            with storage:
                storage.start()
                for name in ("left","right"):
                    print(storage.launch(name, flags="--mouse"), flush=True)
                print("Press Enter here to stop this demo and remove the temporary library.",flush=True)
                sys.stdin.readline()
        elif args.profile:
            with storage:
                print(json.dumps(storage.costs(args.cycles)), flush=True)
        elif args.recovery:
            from recovery import measured
            with storage:
                result = measured(storage,args.updates)
                result["reads"]=storage.reads()
                result["evidence"]=storage.evidence()
            print(json.dumps(dict(result,size=args.size,comparison_after=storage.profile["comparison_after"])),flush=True)
        elif args.delta:
            storage.close()
            sp.run(storage.deno+[ROOT/"tests/owner_perf/delta.ts",storage.control,str(args.size),
                                 storage.session_path],env=storage.env,check=True)
        elif args.idle_seconds:
            with storage, multiprocessing.get_context("fork").Pool(3) as pool:
                for result in pool.imap_unordered(idle_arm, (0, 1, 4)):
                    print(json.dumps(result), flush=True)
        else:
            print(json.dumps(bench(args.size, args.launches, args.updates, 60, args.reader,
                                   fixture=storage)), flush=True)

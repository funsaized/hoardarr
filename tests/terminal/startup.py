"""Type through a cold start at 20 keys/s. Verify every prefix, then the underlying list."""
import contextlib
import json
import os
import sys

from benchmark import quantiles
from shared import Library, Take, ESC, clock


class Probe(Take):
    armed = False

    def record(self, kind, body):
        if kind == "o" and ESC+"[?1049h" in body:
            self.armed = True


def measure(size, launches, fixture=None, *, lite=False, on_first=None, on_launch=None):
    first, armed, edits, gaps = [], [], [], []
    missed = 0
    with (contextlib.nullcontext(fixture) if fixture else Library(size)) as lib:
        for _ in range(launches):
            lib.stop()
            (lib.root / "checkpoint").unlink(missing_ok=True)
            lib.start()
            p = Probe()
            try:
                if on_launch is not None:
                    on_launch()
                start = clock()
                prefix = "DENO_V8_FLAGS=--lite-mode " if lite else ""
                os.write(p.fd, (prefix+lib.launch()+"\r").encode())
                while not p.armed:
                    assert clock()-start < 4 and p.pump(.1)
                ready = clock()
                armed.append((ready-start)*1000)
                phrase = "xabcdefghijklmnopqrstuvwxyza1234567890ab"
                sent = []
                seen = 0
                last = None
                while seen < len(phrase):
                    now = clock()
                    if len(sent) < len(phrase) and now >= ready + len(sent)/20:
                        key = ("/" if not sent else "") + phrase[len(sent)]
                        os.write(p.fd, key.encode())
                        sent.append(now)
                    screen = p.vt.text()
                    # A coalesced paint may contain several characters. Count skipped
                    # intermediate frames and verify the complete prefix each time.
                    for end in range(len(sent), seen, -1):
                        if "› "+phrase[:end]+"▌" in screen:
                            painted = clock()
                            missed += end-seen-1
                            edits.extend((painted-t)*1000 for t in sent[seen:end])
                            if last is None:
                                first.append((painted-start)*1000)
                                if on_first is not None:
                                    on_first(p.fd)
                            else:
                                gaps.append((painted-last)*1000)
                            last = painted
                            seen = end
                            break
                    if seen < len(sent):
                        assert clock()-sent[seen] < 2, screen
                    if seen < len(phrase):
                        due = ready+len(sent)/20 if len(sent) < len(phrase) else clock()+.1
                        assert p.pump(max(0, min(.1, due-clock())))
                p.wait("Current", 60)
                p.wait("› "+phrase+"▌")
                p.key(ESC, .1)
                p.wait("Archive 2")
                p.key("\x04", .08)
                p.shell()
            finally:
                p.close()
    raw = (dict(raw_ms=dict(armed=armed,echo=first,edit=edits,gap=gaps))
           if on_first is not None else {})
    return dict(size=size, reader=lib.reader, keys_s=20, skipped_prefixes=missed, **raw,
                missed_inputs=launches*len(phrase)-len(edits), timeouts=0,
                input_armed_ms=quantiles(armed), first_echo_ms=quantiles(first),
                key_to_paint_ms=quantiles(edits), gap_ms=quantiles(gaps))


def opening(lib, count):
    """Time both service delivery and the full animation on fresh, warm PTYs."""
    from storage import clock_sample
    rows = []
    for _ in range(count):
        p = Probe()
        try:
            before = p.bytes
            offset = lib.trace.stat().st_size
            wall, delta, error = clock_sample()
            start = clock()
            os.write(p.fd, (lib.launch(flags="--motion Always")+"\r").encode())
            for term in ("Current", "A Quiet Winter", "Archive 2", "Verified on disk",
                         "1 review", "1 / 15", "a Ask about"):
                p.wait(term, 6)
            end = clock()
            assert p.armed
            _, new_delta, new_error = clock_sample()
            assert abs(new_delta-delta)+new_error+error < .002
            # Only this warm viewer is connected. Its ready, heartbeat and
            # notice frames are small. The first large reply is the full page.
            with lib.trace.open("rb") as f:
                f.seek(offset)
                events = [json.loads(line) for line in f if line.startswith(b'{"perf":')]
            page = next(e for e in events if e["stage"]=="socket" and e["bytes"] > 512)
            ready = page["at"]/1000 - delta
            assert wall-.002 <= page["at"]/1000 and ready <= end+.002
            rows.append([round(1000*(ready-start), 3),round(1000*(end-start), 3),
                         p.bytes-before,round(1000*abs(delta-new_delta), 4)])
            p.key("\x04",.05)
            p.shell()
        finally:
            p.close()
    return dict(fields=["warm_page_socket_ms","useful_cells_ms","pty_bytes","clock_delta_ms"],
                samples=rows, socket_ms=quantiles([r[0] for r in rows]),
                visible_ms=quantiles([r[1] for r in rows]), bytes=quantiles([r[2] for r in rows]))


if __name__ == "__main__":
    count = int(sys.argv[1]) if len(sys.argv)>1 else 30
    for n in (500, 5000):
        print(json.dumps(measure(n, count)), flush=True)

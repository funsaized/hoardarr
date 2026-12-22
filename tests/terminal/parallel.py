"""Four real viewers, one paused, with repeated strict socket reconnects."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
import signal
import sys
from benchmark import quantiles
from faults import dial, wire, request, get
from shared import Library, Take, clock, DOWN

def reconnect(lib):
    cursor = None
    times = []
    for _ in range(101):
        t = clock()
        with dial(lib) as s, s.makefile("rb") as stream:
            resume = {"resume":cursor} if cursor else {}
            s.sendall(wire(op="subscribe", **resume) + request("Archive 22"))
            ready = get(stream)
            assert ready["reset"] == (cursor is None)
            page = get(stream)
            assert page["kind"] == "page" and page["freshness"] == "current"
            assert page["items"][0]["key"] == "m-22"
            if cursor:
                times.append(1000*(clock()-t))
            cursor = dict(boot=page["boot"],seq=page["throughSeq"])
    return quantiles(times)


def write_outcome(first_end, painted, committed, ack, injection):
    """A slow store never turns the original four-viewer timeout into a pass."""
    if painted is None or painted < committed-.002:
        raise ValueError("No current burst after the final durable write")
    if not injection-.002 <= committed <= ack+.002:
        raise ValueError("Invalid writer clock")
    ms=lambda value:round(1000*(value-injection),3)
    timeout=painted>first_end or ack>first_end+15
    return dict(first_window_ms=ms(first_end),committed_ms=ms(committed),ack_ms=ms(ack),
                recovered_ms=ms(painted),timeouts=int(timeout),
                elapsed_ms="Infinity" if timeout else round(1000*(painted-committed),3))


def exercise(lib, *, running=False):
    if not running:
        lib.start()
    clients = [Take() for _ in range(4)]
    try:
        for i,p in enumerate(clients):
            p.key(lib.launch(str(i), "--ssh --motion Skip --mouse")+"\r",.05)
        for i,p in enumerate(clients):
            p.wait("Current", 60)
            p.key(DOWN*(i+1),.05)
            p.wait(f"Ask about Archive {i+2} (")
        times = reconnect(lib)
        stalled = clients[-1]
        group = os.tcgetpgrp(stalled.fd)
        with open(f"/proc/{group}/task/{group}/children") as children:
            renderer = int(children.read().strip())
        active = clients[:-1]
        sample = []
        echoes = []
        draft = ""
        initial = [p.bytes for p in active]
        key_gaps = []
        finishes = []
        timeline = []
        previous = None
        painted = None
        os.kill(renderer,signal.SIGSTOP)
        try:
            clients[0].key("a",.1)
            # Swamp can spend seconds on this write. Keep key injection, VT
            # observation and progress independent of its acknowledgement.
            def writer():
                return lib.update(burst=7),clock()
            with ThreadPoolExecutor(1) as pool:
                start = clock()
                # The first block is always the original 1,000 edits. If its
                # deadline was missed, maintain the same offered load until
                # the original write completes. Never submit a second batch.
                for i in range(4800):
                    if i==25:
                        injection=clock()
                        write = pool.submit(writer)
                    letter = chr(97+i%26)
                    if i%40==0:
                        draft = ""
                    t = clock()
                    if previous:
                        key_gaps.append(1000*(t-previous))
                    previous = t
                    sent = t
                    os.write(clients[0].fd, (("\x15" if not draft else "")+letter).encode())
                    draft += letter
                    clients[0].wait("› "+draft+"▌")
                    end = clock()
                    echoes.append(1000*(end-t))
                    finishes.append(end)
                    if i%5 in (0,2):
                        value = 10+len(sample)%80
                        t = clock()
                        lib.sample(value)
                        for p in active:
                            p.wait("E01 "+str(value)+"%")
                        sample.append(1000*(clock()-t))
                    # One monotonic clock. An observation across three PTYs can
                    # postpone injection of the following key. Keep the full
                    # paint gap, including this wait, against the 100 ms gate.
                    timeline.append([sent, end, sample[-1] if i%5 in (0,2) else None])
                    if not painted:
                        screen = clients[0].vt.text()
                        if "Archive 2 · Cut 7" in screen and "Current" in screen:
                            painted = clock()
                    clients[0].hold(max(0,start+(i+1)/20-clock()))
                    if i==999:
                        first_end=clock()
                        if painted is None:
                            print("Unconfirmed burst at edit 1000",file=sys.stderr,flush=True)
                    if i>=999 and i%5==4 and write.done():
                        committed,ack=write.result()
                        if painted is not None:
                            break
                else:
                    raise TimeoutError("Four-viewer burst did not recover")
                i_count=i+1
                duration = clock()-start
                traffic = [(p.bytes-n)/duration for p,n in zip(active,initial)]
                write_result=write_outcome(first_end,painted,committed,ack,injection)
        finally:
            os.kill(renderer,signal.SIGCONT)
        resume = clock()
        # A unique value after resumption cannot match an old buffered frame.
        lib.sample(96)
        stalled.wait("E01 96%")
        ms = (clock()-resume)*1000
        for i,p in enumerate(clients):
            p.wait("E01 96%")
            p.wait(f"Archive {i+2} · Cut 7")
            p.wait("Current")
        assert "› "+draft+"▌" in clients[0].vt.text()
        return dict(echo_ms=quantiles(echoes),reconnect_ms=times,
                    edits_s_and_sample_ms=timeline,
                    sample_all_active_ms=quantiles(sample),active_bytes_second=traffic[0],
                    bytes_per_active_pty_second=traffic, input_interval_ms=quantiles(key_gaps),
                    gap_ms=quantiles([1000*(b-a) for a,b in zip(finishes,finishes[1:])]),
                    stalled_catchup_ms=ms, burst_visible_by_ms=1000*(painted-committed),
                    seconds=duration, missed_inputs=i_count-len(echoes),
                    missed_active_samples=2*(i_count//5)-len(sample),burst=write_result,
                    timeouts=write_result["timeouts"],keys_offered=i_count)
    finally:
        for p in clients:
            p.key("\x04",.08)
            p.shell()
            p.close()

if __name__=="__main__":
    for size in (500,5000):
        with Library(size) as lib:
            print(json.dumps(dict(size=size,**exercise(lib))),flush=True)

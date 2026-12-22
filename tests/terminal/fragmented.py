"""Cold typing through fragmented socket replies and a live burst."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
import re
import select
import socket
import time

from benchmark import quantiles
from shared import Library, Take, clock


def relay(listener, destination):
    """Split eight live replies per second into 25 pieces, 40 ms apart."""
    client, _ = listener.accept()
    fragments = 0
    live = 0
    live_parts = 0
    with client, socket.socket(socket.AF_UNIX) as server:
        server.connect(destination)
        server.settimeout(4)
        buf = bytearray()
        deadline = clock() + 30
        while clock() < deadline:
            ready, _, _ = select.select([client,server],[],[],2)
            if client in ready:
                packet = client.recv(65536)
                if not packet:
                    break
                server.sendall(packet)
            if server in ready:
                chunk = server.recv(65536)
                if not chunk:
                    break
                buf.extend(chunk)
                while b"\n" in buf:
                    end = buf.index(10)+1
                    frame = bytes(buf[:end])
                    del buf[:end]
                    if json.loads(frame)["kind"] == "live":
                        live += 1
                        parts = 4 if live%8 == 0 else 3
                        live_parts += parts
                        offsets = [i*len(frame)//parts for i in range(parts+1)]
                    elif "白".encode() in frame:
                        offsets = [0, frame.index("白".encode())+1, len(frame)]
                    else:
                        offsets = [0, len(frame)]
                    for i, (a,b) in enumerate(zip(offsets,offsets[1:])):
                        if i:
                            time.sleep(.04)
                        client.sendall(frame[a:b])
                        fragments += 1
    return dict(fragments=fragments, live_fragments=live_parts)


class Observer(Take):
    def __init__(self):
        self.samples = []
        self.measuring = False
        super().__init__()

    def pump(self, duration):
        ok = super().pump(duration)
        if self.measuring:
            match = re.search(r"E01 (\d+)%", self.vt.text())
            if match:
                n = int(match[1])
                if not self.samples and n == 75:
                    return ok
                if not self.samples or self.samples[-1] != n:
                    self.samples.append(n)
        return ok


def exercise(lib):
    p = Observer()
    listener = socket.socket(socket.AF_UNIX)
    path = str(lib.root/"fragmented.sock")
    listener.bind(path)
    listener.listen(1)
    listener.settimeout(8)
    try:
        with ThreadPoolExecutor(1) as pool:
            forwarded = pool.submit(relay,listener,lib.socket)
            lib.start()
            command = lib.launch("fragmented").replace(lib.socket,path)
            p.key(command+"\r", .01)
            p.key("a", .01)
            start = clock()
            latencies = []
            draft = ""
            sent = []
            for i in range(340):
                if i == 40:
                    p.wait("Current")
                    p.measuring = True
                    start = clock()-2
                t = clock()
                if i == 65:
                    lib.update(burst=8)
                if i>=40 and i%5 in (0,2):
                    sent.append(10+i%80)
                    lib.sample(sent[-1])
                if i and i%40==0:
                    os.write(p.fd,b"\x15")
                    draft = ""
                key = chr(97+i%26)
                draft += key
                os.write(p.fd,key.encode())
                p.wait("› "+draft+"▌", 1)
                latencies.append((clock()-t)*1000)
                p.hold(max(0,start+(i+1)/20-clock()))
            p.wait("Archive 2 · Cut 8")
            p.wait("Current")
            p.wait(f"E01 {sent[-1]}%")
            assert p.samples == sent, (p.samples, sent)
            assert draft+"▌" in p.vt.text()
            p.key("\x04", .05)
            p.shell()
            return dict(echo_ms=quantiles(latencies),**forwarded.result(timeout=3),
                        samples_sent=len(sent),samples_painted=len(p.samples),burst=250)
    finally:
        listener.close()
        p.close()


if __name__ == "__main__":
    for size in (500,5000):
        for reader in ("session","paged"):
            with Library(size,reader) as lib:
                print(json.dumps(dict(size=size,reader=reader,**exercise(lib))),flush=True)

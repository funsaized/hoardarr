"""Compare incremental output with a new libvterm instance for each full frame."""
from collections import Counter
import json
import sys
from take import Terminal

vt = {}
miss = Counter()
total = Counter()
for renderer, t, w, h, stream, expected, full in json.load(open(sys.argv[1])):
    if renderer not in vt:
        vt[renderer] = Terminal(w, h)
    term = vt[renderer]
    if (term.w, term.h) != (w, h):
        term.resize(w, h)
    term.feed(stream.replace("\n","\r\n").encode())
    ref = Terminal(w, h)
    ref.feed(full.encode())
    total[renderer] += 1
    if term.text()!=ref.text():
        if not miss[renderer]:
            print(renderer,t,"first mismatch")
            for a,b in zip(term.text().splitlines(),ref.text().splitlines()):
                if a!=b:
                    print(repr(a),repr(b))
                    break
        miss[renderer]+=1
print(total, miss)
assert not miss["cell"]

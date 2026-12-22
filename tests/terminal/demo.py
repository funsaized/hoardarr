"""Run a shared offline fixture until the operator exits."""
import argparse
import sys
from shared import Library
from terminal_readers import reader_argument

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("size",type=int,nargs="?",default=5000,choices=(500,5000))
reader_argument(parser, "demo")
args = parser.parse_args()
with Library(args.size,"paged" if args.reader=="paged" else "session",notices=True) as lib:
    cut = 0
    if args.reader == "companion":
        lib.update(comparable=True)
    lib.start()
    for name in ("left", "right"):
        print(lib.launch(name, "--mouse"))
    print("Enter a percentage (0–99), single, burst, miss, offline, online, stop, start or quit.",flush=True)
    for line in sys.stdin:
        command = line.strip()
        if command=="quit":
            break
        if command=="stop":
            lib.stop()
        elif command=="start" and not lib.server:
            lib.start()
        elif command in ("single", "burst", "miss"):
            cut += 1
            missed = command == "miss"
            lib.update(notify=not missed, loseHint=missed,
                       **{"burst" if command=="burst" else "single": cut})
        elif command in ("offline","online"):
            lib.update(offline=command=="offline")
        elif lib.server and command.isdecimal() and len(command)<=2:
            lib.sample(int(command))
        else:
            print("Check the command and service state.")

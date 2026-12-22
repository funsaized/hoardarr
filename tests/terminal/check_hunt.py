"""Check the recorded cells with independent libvterm, without loading terminal code."""
from check_library import verify
import sys
import json
from pathlib import Path
here=Path(__file__).parent
path=Path(sys.argv[1]) if len(sys.argv)>1 else here/"milestone5.cast"
result=verify(path,[
    ("shows","North Quay","S Shows"),
    ("season","Season 1","4 present, 1 missing, 2 yet to air"),
    ("episode","E05 · Tide Tables","2026-12-17"),
    ("inspect","S01E05","Dated shortlist"),
    ("fresh","S01E05","Coast timed out"),
    ("back","E05 · Tide Tables","2026-12-17"),
    ("queue","Radio Salt","Submission pending"),
    ("prior","Radio Salt (1986)","Dated shortlist"),
    ("compare","Coast timed out","Agent pick","B saves 0.6 GiB","21 seeders"),
    ("filter","Size","2 hidden","Agent pick"),
    ("checks","Pier","Observed","Eligible"),
    ("preview","[ Back ]","Use SOUTH once","Estimate","bytes"),
    ("confirm","[ Use SOUTH once ]"),
    ("lost","reply unconfirmed"),
    ("lookup","SOUTH locked","Key "),
    ("restored","icanon","echo"),
])
switch=verify(Path(sys.argv[2]) if len(sys.argv)>2 else here/"milestone5-switch.cast",[
    ("title","Radio Salt","Queue"),
    ("prior","Dated shortlist","TIDE"),
    ("stall","384 MiB","Coast timed out"),
    ("compare","B saves 0.6 GiB","384 MiB"),
    ("preview","[ Back ]","Retain 402653184 bytes","TIDE","Switch to SOUTH"),
    ("affirmative","[ Switch to SOUTH ]"),
    ("saved","SOUTH locked · waiting for switch","Key "),
    ("shell","demo $"),
])
print(json.dumps(dict(hunt=result,switch=switch)))
if len(sys.argv)==1:
    evidence=json.loads((here/"milestone5.json").read_text())
    assert evidence["recordings"]==dict(hunt=result,switch=switch)
    j=evidence["switch"]
    assert j["before"]==j["after"] and j["after"][2]==384*2**20 and j["south"]==0 and j["phase"]=="committed"
    from check_library import check_measurements
    check_measurements(evidence)
    from gates import misses
    for row in evidence["repeats"]:
        assert misses(row["measurement"])["misses"]==row["misses"]
    assert all(r["hostPayloadBytes"]==0 and not r["guest"]["effects"] and r["guest"]["volumes"]==1
               for r in evidence["share"])

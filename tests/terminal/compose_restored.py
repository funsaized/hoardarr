"""Read an old question and a committed command after restoring all four volumes."""
import json
import os
from pathlib import Path
import socket
import subprocess as sp
import tempfile


def disk():
    root=Path("/evidence")
    old=json.loads((root/"messages.get").read_text())
    before=json.loads((root/"afterlivecheck/export.json").read_text())
    commands=[r["value"]["content"] for r in before["records"] if r["group"]=="swamp"
              and r["value"].get("specName")=="ownerCommand" and r["value"]["isLatest"]]
    return old,commands


def wire(op,**data):
    with socket.socket(socket.AF_UNIX) as conn:
        conn.settimeout(60)
        conn.connect("command.sock")
        conn.sendall((json.dumps(dict(v=2,op=op,input=data))+"\n").encode())
        return json.loads(conn.makefile("rb").readline(1048577))


def main():
    assert __debug__ and os.getuid()==1000 and socket.if_nameindex()==[(1,"lo")]
    assert Path.cwd()==Path("/instance")
    old,commands=disk()
    assert old["state"]=="question" and commands
    with tempfile.TemporaryDirectory(prefix="check-",dir="/tmp") as tmp:
        server=sp.Popen(["/opt/hoardarr/bin/hoardarr-terminal","--dir","/instance","--serve",
                         "--runtime",tmp],stdout=sp.PIPE)
        try:
            assert server.stdout.readline().startswith(b"Ready")
            os.chdir(tmp)
            assert wire("capabilities")["effects"]==[]
            assert wire("messages.get",id=old["id"])==old
            for row in commands:
                key=row["key"]
                result=wire("operations.status",key=key)
                fields=("key","op","actor","subject","revision","started","finished")
                assert result==dict({k:row[k] for k in fields},**row["outcome"]),list(result)
                message=wire("messages.get",id=result["result"]["id"])
                assert message["actor"]==row["actor"]=="terminal-owner"
                print(json.dumps(dict(command=key,message=message["id"],oldQuestion=old["id"],
                                      state=result["state"])),flush=True)
        finally:
            server.terminate()
            assert server.wait(timeout=90)==0
            os.chdir("/instance")


if __name__=="__main__":
    main()

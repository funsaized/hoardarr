"""Exercise kernel limits in disposable guest-local filesystems. No admission capability."""
import argparse
import inspect
from pathlib import Path
import shlex

from appliance import machine


def probe():
    import ctypes as c
    import errno
    import json
    import os
    from pathlib import Path
    import resource
    import signal
    import socket
    import subprocess as sp
    import sys
    import tempfile
    import traceback

    assert __debug__ and os.getuid() == 0 and not Path("/etc/hoardarr/instance.json").exists()
    assert {name for _, name in socket.if_nameindex()} <= {"lo"}
    uid, gid = map(int, sys.argv[1:])
    assert 0 < uid < 65534 and 0 < gid < 65534
    mib = 1 << 20
    floor = 4 * mib
    block = 4096
    # Linux UAPI linux/quota.h, if_dqblk. QIF_BLIMITS are in KiB.
    class Limits(c.Structure):
        _fields_ = [(key, c.c_uint64) for key in
                    ("hard", "soft", "used", "ihard", "isoft", "files", "btime", "itime")]
        _fields_.append(("valid", c.c_uint32))

    libc = c.CDLL(None, use_errno=True)

    def quota(path, set_limit=False):
        device = sp.check_output(["findmnt", "-n", "-o", "SOURCE", "-T", path]).strip()
        assert device.startswith(b"/dev/loop")
        data = Limits(hard=mib//1024, valid=1)
        command = 0x800008 if set_limit else 0x800007
        if libc.quotactl(c.c_int(command << 8), device, uid, c.byref(data)):
            raise OSError(c.get_errno(), os.strerror(c.get_errno()))
        return dict(limit=data.hard*1024, used=data.used)

    def spawn(user, group, fn):
        pid = os.fork()
        if not pid:
            try:
                os.setgroups([])
                os.setgid(group)
                os.setuid(user)
                assert os.getuid() and "CapEff:\t0000000000000000" in Path("/proc/self/status").read_text()
                fn()
            except BaseException:
                traceback.print_exc()
                os._exit(1)
            os._exit(0)
        return pid

    def wait(pid, status=0):
        assert os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]) == status

    def space(path):
        v = os.statvfs(path)
        return dict(free=v.f_bfree*v.f_frsize, available=v.f_bavail*v.f_frsize)

    def mount(image, path):
        sp.run(["mount", "-o", "loop,usrquota,nosuid,nodev,noexec,nodiscard", image, path],
               check=True)

    def reserve(path):
        with (path/"owner/payload").open("xb") as f:
            os.posix_fallocate(f.fileno(), 0, mib)
            os.fsync(f.fileno())
        os.fsync(os.open(path/"owner", os.O_DIRECTORY))
        os.kill(os.getpid(), signal.SIGKILL)

    def denied(path, expected):
        with path.open("ab", buffering=0) as f:
            try:
                f.write(b"x")
                os.fsync(f.fileno())
            except OSError as exc:
                assert exc.errno == expected, exc
            else:
                raise AssertionError("Unexpected growth")

    def consume(path):
        with (path/"other/bulk").open("xb", buffering=0) as f:
            for n in (mib, block):
                while True:
                    try:
                        os.posix_fallocate(f.fileno(), f.tell(), n)
                        f.seek(n, 1)
                    except OSError as exc:
                        assert exc.errno == errno.ENOSPC
                        break
            os.fsync(f.fileno())

    def write_reserved(path):
        with (path/"owner/payload").open("r+b", buffering=0) as f:
            assert f.write(b"Q"*mib) == mib
            os.fsync(f.fileno())

    def bounded_worker(fd, folder, write):
        # One synthetic payload, no sidecars. Limits apply to this child only.
        resource.setrlimit(resource.RLIMIT_FSIZE, (mib, mib))
        signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
        for operation, code in [
            (lambda: os.ftruncate(fd, mib+1), errno.EFBIG),
            (lambda: os.pwrite(fd, b"x", mib), errno.EFBIG),
            (lambda: (folder/"sidecar").open("xb"), errno.EACCES),
            (lambda: (folder/"payload").open("ab"), errno.EACCES),
        ]:
            try:
                operation()
            except OSError as exc:
                assert exc.errno == code, exc
            else:
                raise AssertionError("Worker exceeded the file boundary")
        if write:
            assert os.pwrite(fd, b"Q"*mib, 0) == mib
            os.fsync(fd)

    def bounded(path):
        folder = path/"owner"
        assert folder.stat().st_uid == 0
        folder.chmod(0o700)
        payload = folder/"payload"
        comp = spawn(65534, 65534, lambda: consume(path))
        fd = os.open(payload, os.O_RDWR | os.O_NOFOLLOW)
        try:
            st = os.fstat(fd)
            assert st.st_nlink == 1 and st.st_uid == uid and st.st_size == mib
            wait(spawn(uid, gid, lambda: bounded_worker(fd, folder, False)))
            wait(comp)
            pressure = space(path)
            assert pressure["available"] == 0 and pressure["free"] >= floor
            assert payload.read_bytes() == bytes(mib)
            wait(spawn(uid, gid, lambda: bounded_worker(fd, folder, True)))
        finally:
            os.close(fd)
        assert list(folder.iterdir()) == [payload] and payload.read_bytes() == b"Q"*mib
        return pressure

    def exercise(root, role, confined):
        if confined:
            role += "-bounded"
        image, path = root/(role+".img"), root/role
        path.mkdir()
        with image.open("xb") as f:
            os.posix_fallocate(f.fileno(), 0, 64*mib)
        sp.run(["mkfs.ext4", "-q", "-m", "12", "-b", str(block), "-O", "quota",
                "-E", "nodiscard,lazy_itable_init=0,lazy_journal_init=0", image], check=True)
        assert image.stat().st_blocks*512 >= image.stat().st_size
        mount(image, path)
        try:
            for name, group in [("owner", gid), ("other", 65534)]:
                (path/name).mkdir()
                os.chown(path/name, 0, group)
                (path/name).chmod(0o770)
            quota(path, True)
            assert quota(path) == dict(limit=mib, used=0)
            wait(spawn(uid, gid, lambda: reserve(path)), -signal.SIGKILL)
            before = quota(path)
            assert before == dict(limit=mib, used=mib)
        finally:
            sp.run(["umount", path], check=True)
        mount(image, path)
        try:
            assert quota(path) == before
            initial = space(path)
            assert initial["available"] > mib
            if confined:
                pressure = bounded(path)
                assert quota(path) == before and space(path)["free"] >= floor
                print(json.dumps(dict(role=role, filesystem="ext4", afterRemount=before,
                                      workerExit=-signal.SIGKILL, extraByte="EFBIG", sidecar="EACCES",
                                      sparseGrowth="EFBIG", competitor="ENOSPC",
                                      competitorBytes=(path/"other/bulk").stat().st_size,
                                      initial=initial, pressure=pressure, afterWrite=space(path),
                                      verifiedBytes=mib, floor=floor, authorized=False)), flush=True)
                return
            # Both attempts run with free blocks left. A capacity check alone would allow them.
            for name in ("payload", "sidecar"):
                wait(spawn(uid, gid, lambda: denied(path/"owner"/name, errno.EDQUOT)))
            assert (path/"owner/sidecar").stat().st_size == 0
            assert (path/"owner/payload").stat().st_size == mib
            # A physical quota cannot verify a logical manifest. Even with
            # quota exhausted a zero-filled hole may extend a file.
            sidecar = path/"owner/sidecar"
            wait(spawn(uid, gid, lambda: os.truncate(sidecar, mib+1)))
            sparse = sidecar.stat()
            assert sparse.st_size == mib+1 and sparse.st_blocks == 0
            comp = spawn(65534, 65534, lambda: consume(path))
            writer = spawn(uid, gid, lambda: denied(path/"owner/payload", errno.EDQUOT))
            wait(comp)
            wait(writer)
            final = space(path)
            assert final["available"] == 0 and final["free"] >= floor
            wait(spawn(uid, gid, lambda: write_reserved(path)))
            assert (path/"owner/payload").read_bytes() == b"Q"*mib
            assert quota(path) == before and space(path)["free"] >= floor
            print(json.dumps(dict(role=role, filesystem="ext4", afterRemount=before,
                                  workerExit=-signal.SIGKILL, extraByte="EDQUOT", sidecar="EDQUOT",
                                  sparseBytes=sparse.st_size, sparseBlocks=sparse.st_blocks,
                                  competitor="ENOSPC", competitorBytes=(path/"other/bulk").stat().st_size,
                                  initial=initial, pressure=final, afterWrite=space(path),
                                  verifiedBytes=mib, floor=floor, authorized=False)), flush=True)
        finally:
            sp.run(["umount", path], check=True)

    assert sp.check_output(["findmnt", "-n", "-o", "FSTYPE", "-T", "/var/tmp"]).strip() == b"ext4"
    with tempfile.TemporaryDirectory(dir="/var/tmp", prefix="byte-floor-") as folder:
        root = Path(folder)
        root.chmod(0o711)
        for confined in (False, True):
            for role in ("staging", "destination"):
                exercise(root, role, confined)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("id")
    args = parser.parse_args()
    args.work = args.work.resolve()
    vm = machine(args).verify()
    source = inspect.getsource(probe) + "\nprobe()"
    vm.shell('test ! -e /etc/hoardarr/instance.json && cd / && '
             'sudo -n unshare --mount --net --propagation private -- '
             'env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/nonexistent python3 -I -c '
             + shlex.quote(source) + ' "$(id -u)" "$(id -g)"')

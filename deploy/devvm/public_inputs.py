"""Shared rules for portable DevVM exports and runtime archives."""
from pathlib import Path
import stat
import tarfile


def portable_member(member: tarfile.TarInfo) -> tarfile.TarInfo | None:
    # Deno keys generated JS and analysis databases by absolute source path.
    # Only dependency downloads and the pinned bundler belong in an image.
    parts = Path(member.name).parts
    if len(parts) > 1 and parts[0] == "deno-cache":
        if parts[1] not in ("dl", "npm", "remote", "jsr"):
            return None
    return member


def export_member(member: tarfile.TarInfo) -> tarfile.TarInfo | None:
    if portable_member(member) is None:
        return None
    member.uid = member.gid = 0
    member.uname = member.gname = "root"
    member.mtime = 0
    return member


def runtime_modes(runtime: Path) -> None:
    # Git preserves the executable bit, but worktree and archive umasks vary.
    # Normalize the private staging copy only. Never follow symbolic links.
    for path in [runtime, *runtime.rglob("*")]:
        mode = path.lstat().st_mode
        if stat.S_ISDIR(mode):
            path.chmod(0o755)
        elif stat.S_ISREG(mode):
            path.chmod(0o755 if mode & 0o111 else 0o644)

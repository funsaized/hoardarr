#!/usr/bin/env python3
"""Check local Markdown links and section anchors without a network dependency."""
from pathlib import Path
import re
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
LINK = re.compile(r'\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\s*\)')
FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
HEADING = re.compile(r"^ {0,3}#{1,6}\s+(.+?)\s*$")


def prose(file):
    """Ignore examples inside fenced blocks, including blocks in numbered steps."""
    fence = ""
    for number, line in enumerate(file.read_text(encoding="utf-8").splitlines(), 1):
        if fence:
            if re.fullmatch(re.escape(fence) + re.escape(fence[0]) + r"*", line.strip()):
                fence = ""
            continue
        marker = FENCE.match(line)
        if marker:
            fence = marker[1]
            continue
        yield number, line


def anchors(file):
    result = set()
    for _, line in prose(file):
        heading = HEADING.match(line)
        if not heading:
            continue
        title = re.sub(r"\s+#+$", "", heading[1])
        title = re.sub(r"\[([^]]+)\]\([^)]+\)", r"\1", title)
        slug = re.sub(r"[^\w -]", "", title.lower()).replace(" ", "-")
        name = slug
        counter = 0
        while name in result:
            counter += 1
            name = f"{slug}-{counter}"
        result.add(name)
    return result


def check(root, files):
    headings = {}
    for file in files:
        for line_no, line in prose(file):
            for match in LINK.finditer(line):
                link = match[1] or match[2]
                url = urlsplit(link)
                if url.scheme or url.netloc:
                    continue
                path = unquote(url.path)
                dest = (file.parent / path).resolve() if path else file
                where = f"{file.relative_to(root)}:{line_no}: {link}"
                if not dest.is_relative_to(root):
                    yield where + " leaves the source tree"
                elif not dest.exists():
                    yield where + " has no target"
                elif url.fragment and dest.suffix.lower() == ".md" and dest.is_file():
                    if dest not in headings:
                        headings[dest] = anchors(dest)
                    if unquote(url.fragment) not in headings[dest]:
                        yield where + " has no matching heading"


if __name__ == "__main__":
    files = [ROOT / name for name in ("README.md", "CONTRIBUTING.md", "SECURITY.md",
                                       "STRATEGY.md", "THIRD_PARTY_NOTICES.md")]
    files.extend(sorted((ROOT / "docs").rglob("*.md")))
    files.extend(sorted((ROOT / "tests/terminal/release").glob("*.md")))
    errors = list(check(ROOT, files))
    if errors:
        raise SystemExit("\n".join(errors))
    print(f"Checked local links and headings in {len(files)} documentation files")

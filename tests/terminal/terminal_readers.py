"""Reader policy for the read-only terminal launchers. Writer pins stay profile-specific."""

DEFAULT_READER = "companion"
READERS = {
    "devvm": ("companion", "session"),
    "demo": ("companion", "session", "paged"),
    "compose": ("companion", "paged"),
}


def reader_argument(parser, profile):
    parser.add_argument("reader", nargs="?", choices=READERS[profile], default=DEFAULT_READER,
                        help="Use the pinned Swamp query companion by default. Other readers require an explicit choice.")


def verify_reader(reader, companion, expected, digest):
    """An absent or different companion is an error, never permission to run the paged CLI."""
    if reader == "companion":
        if not companion or not companion.is_file() or digest(companion) != expected:
            raise ValueError("Supply the pinned Swamp query companion")

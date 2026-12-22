"""Tie each operator form to the implementation it enters and the authority it keeps.

An owner panel can show the output of an operator job without gaining the job's
permissions. Only the six fixed operations use ownerOperation to enter the CLI.
"""
from collections import Counter
import re


def routes(root, groups, fixed):
    source = (root / "cli/main.ts").read_text()
    forms = [form for g in groups.values() for form in g["forms"]]
    # The compatible reference abbreviated identity preview and described the
    # legacy endpoint in the script tests. Neither opens a new transport.
    forms = ["identity preview" if name == "identity" else name for name in forms]
    if "library board-call" not in forms:
        forms.append("library board-call")
    result = {}

    def add(name, location, reader, effect, home="Operator shell", role="operator"):
        assert name not in result
        verb = name.split()[0]
        matches = list(re.finditer(r'action === "' + re.escape(verb) + '"', source))
        assert matches, name
        path, symbol = location.split("#")
        body = (root / path).read_text()
        assert symbol in body, location
        result[name] = dict(role=role, entry=location, cli_line=1+source.count("\n",0,matches[0].start()),
                            reads=reader, effect=effect, home=home)

    add("init", "src/install.ts#install", "Profile and provider pins",
        "Create demo or native definitions, or prepare Compose templates")
    add("apply", "src/install.ts#install", "Configuration and admission lease",
        "Back up and apply definitions, retain the journal on failed recovery")
    add("doctor", "src/doctor.ts#doctor", "Installation and optional live checks",
        "Diagnostic probes and reports", "Operator shell, Service health")
    add("status", "cli/main.ts#requestStatus", "Catalog, requests, schedule and lease",
        "Inspect", "Automation and Requests")
    add("operations", "src/owner/reference.js#operationCatalog", "Operation forms",
        "Inspect", "Reference")
    add("identity preview", "src/identity.ts#previewIdentities", "Tracked series",
        "Preview identities", "Operator shell, Decisions")
    for form in ("movies", "movies explain"):
        add(form, "src/movies.ts#movieSummary", "Movies, searches and attempts",
            "Inspect", "Library and Repairs")

    for choice, effect in {
        "resolve": "requests.resolve stores possible identities",
        "submit": "requests.submit accepts intent and may start work unless deferred",
        "list": "Inspect request membership",
        "status": "Inspect accepted identity, membership and delivery",
        "run": "Run accepted work",
        "replace": "pipeline.replaceMovieRelease records a wrong release",
    }.items():
        add("request " + choice, "src/requests.ts#requestCommand", "Request and target records",
            effect, "Find and Requests" if choice != "replace" else "Library, Report wrong release")
    for action in ("link", "exclude", "retry", "pause", "resume", "reseed", "recheck"):
        add("resolve " + action, "cli/main.ts#resolveAttention", "Specific case and revision",
            "pipeline.resolveAttention selects " + action,
            "Decisions" if action in ("link","exclude") else "Transfers and Repairs")
    add("confirm-series", "cli/main.ts#confirmSeries", "Tracked series review and revision",
        "tracked-tv.confirmSeries records one identity", "Decisions")
    for name, effect in {
        "plan": "Record a dry run and report",
        "plan --refresh": "Refresh discovery and record a dry run",
        "run": "May acquire, publish, archive and clean up",
        "organize": "Reorganize existing local files without acquisition",
    }.items():
        add(name, "cli/main.ts#reorganize", "Media workflow and lease", effect,
            "Operations" if name != "organize" else "Operator shell")
    for form, effect in {
        "archive": "archives.submit freezes the selection and can dispatch immediately",
        "archive preview": "Store a verified preview without removing files",
        "archive confirm": "archives.confirm approves an exact preview",
        "archive list": "Inspect archive requests",
        "archive status": "Inspect one job",
        "archive cancel": "archives.cancel cancels an unclaimed job",
        "archive run": "pipeline.runArchive processes a claimed removal",
    }.items():
        add(form, "src/archive.ts#archiveCommand", "Local deliveries, archive requests and leases",
            effect, "Operator shell, Library for reviewed copies")

    add("native-init", "src/native.ts#initializeNative", "Private guest identity",
        "Initialize this installation once")
    for form in ("native-check", "native-service-check"):
        add(form, "src/native.ts#assertCommissioned", "Commissioning, network and daemon state",
            "Validate the enrolled guest and record checks")
    add("inhibit", "src/maintenance.ts#inhibitAdmissions", "Admission",
        "Close new admission")
    add("admit", "cli/main.ts#assert-guest", "Commissioning, VPN and lease",
        "Reopen admission after checks")
    add("schedule", "cli/main.ts#activation.json", "Activation and admission",
        "Change scheduler activation")
    for form, symbol, role in (("call","libraryCall","operator"),
                               ("adapter-call","libraryCall","adapter"),
                               ("board-call","boardCall","board")):
        add("library "+form, "src/library_api.ts#"+symbol, "One local v1 frame",
            "See the per-operation v1 table", "Script endpoint", role)
    add("library tick", "src/library_api.ts#processInbox", "Eligible messages and pending parts",
        "Advance the single inbox dispatcher")
    for name, entry, evidence, effect in (
        ("backup","src/backup.ts#backup","Approved roots","Write a scoped snapshot"),
        ("restore","src/maintenance.ts#restoreSnapshot","Verified snapshot and mapping",
         "Restore into separate roots with admission closed"),
        ("recover","cli/main.ts#hoardarr-recovery","Workflow and lease",
         "Reconcile stopped work and recover its owner"),
        ("recover-apply","src/transaction.ts#recoverApplyTransaction","Matching journal and owner",
         "Restore interrupted definitions and validate before releasing the lease"),
        ("recover-maintenance","src/maintenance.ts#recoverSnapshotMaintenance",
         "Maintenance lease","Recover a stopped snapshot operation"),
    ):
        add(name,entry,evidence,effect)
    for action, effect in {
        "export": "Write a frozen inventory and optional mapping",
        "import": "Stage a new generation",
        "verify": "Compare export and staged generation",
        "activate": "Switch the active generation under maintenance",
    }.items():
        add("library "+action, "src/library_migration.ts#migrationCommand",
            "Export bundle and generation bindings", effect)
    for action, symbol, effect in (
        ("inventory","inventoryInstallation","Write a private inventory"),
        ("compare","compareInventories","Compare both inventories and explicit differences"),
        ("prepare","prepareRelocation","Prepare a relocation under maintenance"),
        ("resume","resumeRelocation","Resume the recorded relocation session"),
    ):
        module = {"inventory":"src/migration_inventory.ts",
                  "compare":"extensions/models/_lib/migration.ts"}.get(action, "src/migration_actions.ts")
        add("migration " + action, module + "#" + symbol, "Installation and mapping", effect)

    assert Counter(forms) == Counter(result.keys()), set(forms) ^ result.keys()
    for op, command in fixed.items():
        for name in result:
            if name == command or (command == "resolve" and name.startswith("resolve ")):
                result[name]["typed_owner_route"] = op
    assert {v.get("typed_owner_route") for v in result.values()} == {None, *fixed}
    return result

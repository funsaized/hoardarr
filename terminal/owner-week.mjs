// A list has no acquisition side effects. Removal always starts with a second,
// explicit calendar review and a fresh, complete verified file selection.
export function createWeek(c) {
  const { m, brief: b, form, panel, read, review, explain, facts } = c;
  const zone = () => m.zone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const when = (r) =>
    r.reset + " 00:00 UTC / " + r.resetLocal.date + " " + r.resetLocal.time + " " +
    r.resetLocal.zone;
  const enterZone = (next) =>
    form(
      "Your time zone",
      ["Use the local calendar for arrivals. The regional allowance always resets on Monday UTC."],
      "IANA zone",
      (value) => {
        if (!/^[A-Za-z][A-Za-z0-9_+./-]*$/.test(value)) throw Error();
        new Intl.DateTimeFormat("en", { timeZone: value });
        m.zone = value;
        c.flush();
        next();
      },
      zone(),
    );
  const openPick = (p) =>
    read("Source edition", "briefs.get", {
      id: p.brief,
      run: p.run,
      offset: Math.floor(p.index / 12) * 12,
    }, (data) => {
      const run = data.runs.find((r) => r.id === p.run);
      const row = run?.picks.find((r) => r.id === p.pick);
      if (!row || "m-" + row.tmdbId !== p.target) {
        return explain("Edition changed", ["Check the retained history. No selection made."]);
      }
      c.pick(row, run, data);
    });
  function saved(r) {
    const items = r.rows.map((p) => b(p.title + " (" + p.year + ")", () => openPick(p), p.target));
    panel(r.draft ? "Monday draft" : "Saved lineup", [
      "Eligible " + r.eligible + " · no run scheduled",
      "No grant. Choose each film separately.",
    ], items);
  }
  function lineup(opts = {}) {
    const args = { zone: zone(), ...opts };
    read("Different lineup", "lineups.read", args, (r) => {
      const n = r.rows.length;
      const headline = n + " of 20" +
        (n === 20
          ? " different suggestions"
          : " · " + (20 - n) + " slot" + (n === 19 ? "" : "s") + " unfilled");
      const lines = [
        headline,
        r.screened + " picks across " + r.runs + " saved editions · " + r.excluded.length +
        " prior IDs excluded",
        "0 automatic slots here · no files removed",
        "Reset  " + when(r),
        args.genre ? "Genre  " + args.genre : "",
        args.taste ? "Taste on for this ranking" : "Taste off · latest eligible picks first",
      ].filter(Boolean);
      const freeze = (draft) =>
        review(draft ? "Keep for Monday" : "Save lineup", "lineups.save", {
          ...args,
          revision: r.revision,
          draft,
        }, [
          ...lines,
          ...r.rows.map((p) => p.title + " (" + p.year + ")   " + p.target),
          "Edition  " + r.revision,
          draft
            ? "Draft only · eligible Monday · no run scheduled"
            : "Use these IDs as exclusions next time.",
          "This saves a list. No added demand, budget change or permission.",
        ]);
      function show(page) {
        const start = page * 10;
        const pickRows = r.rows.slice(start, start + 10).map((p, i) =>
          b(
            (start + i + 1) + ". " + p.title + " (" + p.year + ")",
            () => openPick(p),
            p.target + " · " + (p.why.join(" · ") || "Open the original edition for evidence"),
          )
        );
        panel("Different lineup", lines, [
          ...pickRows,
          start + 10 < n && b("Next ten", () => show(page + 1)),
          page > 0 && b("Previous ten", () => show(page - 1)),
          n && b("Save different lineup", () => freeze(false)),
          n && b("Keep for Monday", () => freeze(true)),
          b("Try other criteria", () =>
            form(
              "Genre",
              ["Only matches from retained editions. Clear to remove the filter."],
              "Genre",
              (value) => {
                if (value.length > 80) throw Error();
                lineup({ taste: !!args.taste, ...value ? { genre: value } : {} });
              },
              args.genre || "",
            )),
          b(
            args.taste ? "Order without taste" : "Rerank with taste",
            () => lineup({ ...opts, taste: !args.taste }),
          ),
          b("Extra this week · unavailable", () =>
            explain("Suggestions only", [
              "This installation has no qualified automatic allowance for this lineup.",
              "Open a pick for a separate named request. The weekly scan stays closed if already complete.",
            ])),
          b("Change time zone · " + args.zone, () => enterZone(() => lineup(opts))),
          b("Weekly allowances and arrivals", () => weekly()),
          b("Review brief criteria", () => c.desk("owner.briefs")),
          ...r.drafts.map((d) => b("Draft  " + d.at, () => c.status(d.key))),
          ...r.editions.map((d) => b("Saved  " + d.at, () => c.status(d.key))),
        ]);
      }
      show(0);
    });
  }
  function weekly(expected) {
    read("This week", "week.read", { zone: zone() }, (r) => {
      const count = r.recent.length;
      const digital = r.budget.discovered, feeds = r.budget.feeds;
      const lines = [
        r.regional ? "Picks  " + r.start + " 00:00 UTC to now" : "Regional scan not configured",
        r.region + " digital " + digital + " + feed " + feeds + " = " + (digital + feeds) + "/" +
        r.limit + (r.completedAt ? " · scan closed" : ""),
        "Arrived  " + r.local + " 00:00 " + r.zone + " to now",
        count + " verified local films · " + r.both.length + " also in Picks",
        r.earlier.length + " other arrivals · " + r.waiting.length +
        " picks without a current arrival",
        r.receipts + " delivery events · " + r.unique + " distinct films · " + r.removed +
        " earlier removals",
        "Briefs  " + r.friday.length + " automatic · " + r.shared + " shared · " + r.named +
        " named requests counted separately",
        "Next allowance  " + when(r),
        r.held.length ? r.held.length + " receipts need inspection. Removal held." : "",
        !r.localStorage ? "Local storage unconfirmed. Removal held." : "",
      ].filter(Boolean);
      const batch = (n) => {
        if (!Number.isSafeInteger(n) || n < 1 || n > 500) throw Error();
        panel("Remove local copies", [
          n !== count
            ? "Count mismatch · asked for " + n + " · found " + count
            : "Matched " + count + " local films",
          "At " + r.asOf + " · since " + r.local + " in " + r.zone,
          ...r.recent.map((item) => item.subject + "  " + item.title + "  " + item.verifiedAt),
          "Only these exact deliveries. No refund or automatic replacement.",
        ], [
          count > 0 && count <= 50 && r.localStorage && !r.held.length &&
          b("Review these " + count, () =>
            review("Verify " + count + " copies", "copies.week", {
              zone: r.zone,
              asOf: r.asOf,
              expected: n,
              count,
              revision: r.revision,
              reviewed: true,
            }, [
              "Verify hashes for exactly these " + count +
              " copies and save a new preview. Nothing will be removed.",
              ...r.recent.map((x) => x.subject + "  " + x.title + "  " + x.verifiedAt),
            ])),
          count > 50 && b("Review smaller sets", () => c.desk("owner.deliveries")),
          b("Keep all copies", () => c.close()),
        ]);
      };
      if (expected !== undefined) return batch(expected);
      panel("This week", lines, [
        b("Different lineup", () => lineup()),
        b("Compare title IDs", () =>
          facts("Membership", {
            regional: r.regionalTargets,
            automatic: r.auto,
            sharedWithArrivals: r.both,
            otherArrivals: r.earlier,
            waiting: r.waiting,
            briefs: r.friday,
            unresolved: r.held,
          })),
        b("Change time zone · " + r.zone, () => enterZone(() => weekly())),
        b(
          "Remove local copies",
          () =>
            form(
              "Expected count",
              ["Only local films verified this calendar week. You will review any mismatch."],
              "Number of films",
              (s) => {
                if (!/^\d{1,3}$/.test(s)) throw Error();
                batch(Number(s));
              },
            ),
        ),
        ...r.recent.map((x) =>
          b(x.title + "  " + x.subject, () => c.files(x.subject, x.verifiedAt), x.verifiedAt)
        ),
      ]);
    });
  }
  return { weekly, lineup, saved, enterZone };
}

# Night Shift, the owner's terminal

Hoardarr exists “so you can make an autonomous movie and TV library your own.” Two moments should
carry that promise. On Friday you say exactly what you want and get on with your evening. On
Saturday you open the library and recognize what changed because you asked. The quiet hours in
between are part of the product. [Hoardarr strategy](../../STRATEGY.md)

Make the **title** the organizing unit. You can arrive at a film through search, a conversation, a
recent delivery or the CLI. Each route opens the same film, your current instructions for it, and
what you can do next. Conversations belong to the things you care about. Plain English lets someone
express a complicated request in one turn. A visible button lets them act with one tap when they
already have an episode under their finger.

The offline study opens on four fictional titles. Try **Fill gaps + follow** on _Signal House_,
browse a film while the episode arrives, then ask “What arrived?” The terminal, shelf and file
records share state in the browser. You can also add a movie by name, change its display title and
preview the removal of a copy. The built-in command interpreter and timed transfers simulate the
experience. [Open Night Shift](night-shift-demo.html)

The [product architecture and rollout](browser-discovery.md) carries this study into the appliance.
It covers the returning owner, discovery briefs, title-specific artwork and the checks for a live
release.

## The first minute and the return visit

**A new owner.** Start with one question, “What belongs on your shelf?” Give the prompt focus on
desktop. Show two examples with distinct promises, “Get a movie” and “Follow a show.” Choosing one
lets you type your own title. If you ask for _Dune_, put the matching years and directors side by
side so one tap settles the choice. If you ask for _Dune (2021)_ and the match is clear, accept it.
Show a compact film card with “Looking for a copy” and the option to change the request. The owner
has taught Hoardarr one thing about their taste and can leave immediately.

**An owner coming back.** Replace the stack of old prompts with a short, dated account of what
happened to their titles. For example, “Since Friday · 3 episodes arrived” opens the three episodes.
Below it, show any question that needs this person's judgment. “Which numbering do you use for this
show?” deserves space here. A provider retry belongs with the affected work. If the owner is all
caught up, show their shelf and the prompt. Idle is a good place to leave an autonomous library.

**An owner in the middle of something.** A deep link opens the selected episode directly. Returning
from its receipt restores the season and scroll position. Keep an unfinished draft attached to the
title it mentions. If the owner opens a different series, “skip the next one” still belongs to the
original draft. Reopen a saved conversation or find it from the title's history. The owner can pick
up a decision on their phone even if a different agent accepted the original request.

## A shelf you can operate

Use the same workspace at three scales. At library scale the owner can browse recognizable jackets
and find a title by typing a few letters. At series scale, the cover stays in view and seasons open
as rows. At episode scale, one slot opens into its title, status, instruction and most useful
action. Keep the prompt within reach at every scale. On a phone, a tap opens the detail with an easy
route back to the same slot. A long-running series opens at the selected or most recently relevant
season, with a season picker and an episode list for people who prefer to scan titles.

A season row is the signature control. Eight compact, numbered slots show eight known episodes. Use
a solid fill and check for a local copy, an outlined slot with a removal mark for a copy the owner
removed, and a distinct mark for work in progress. A future episode with a known air date gets its
date. Each slot has a readable status and a full accessible name. Select one to ask “why is this
here?” or act on it. Select a range for “keep these three” or “remove these files.” The selection
labels the prompt with the show, season and count. One click clears it.

The series header answers two different questions in plain sight. “7 of 8 on disk” describes
holdings. “Following new episodes” describes the owner's instruction. A complete season can still
belong to a followed series. A film gets the same treatment in a smaller space: the edition or year,
the copy the owner has, any outstanding request, and its next action. Keep **View file record**
close to a delivered copy, including the real destination, size and verification time.

## How control feels in practice

| Owner's words                                          | What the owner sees                                                                                                                                                                                                               |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| “Get _Signal House_ episode 8 again.”                  | Focus moves to the previously removed slot. The accepted request stays on that slot through search and delivery. It fills when Hoardarr verifies the new copy. The old receipt is still in its history.                           |
| “Get this season through the finale. Episode 3 first.” | The season shows its end condition and E03 carries a priority marker. If the finale date or number is unknown, say so and give the owner an **End follow** action. Asking for season 2 is a separate choice.                      |
| “Keep getting new episodes, but skip this one.”        | The series shows **Following**. The selected episode shows **Skipped by you** with **Resume** beside it. Opening its details explains the exception. Other episodes carry on.                                                     |
| “I’ve seen enough. Stop following.”                    | The standing instruction ends. Existing files are still visible. If another request still wants an episode, name that episode and the request. Offer **Undo** for the preference change.                                          |
| “Remove season 1 from disk.”                           | Show the series, season, exact file count and bytes, followed by **Remove these files**. Report what actually went, including any file that changed before removal. The episode slots keep their history and offer **Get again**. |
| “Change the display title on this film.”               | Show the new title on the jacket immediately after the edit commits. **Undo** restores the label. The file record makes the existing filename visible.                                                                            |

Put effective preferences where the owner encounters their effects. An episode can say “1080p · from
series,” with **Change for this episode** beside it. A movie picked during scheduled discovery can
say “Added by your weekly movie rule” and open that rule. Someone who wants to change the allowance
can do it from a title that used a slot. Someone who just wants the film can leave the details
folded. Persist the owner's choices and let scheduled work continue between conversations.

For someone who knows the library by heart, one command can do an evening’s sorting. Type “Show the
episodes I removed from this season.” The result is a selectable list. Pick two and say “Get these
again.” Show their names above the prompt and put one receipt on each row. Keyboard users can search
actions with a shortcut, move between results with arrows, and act with Enter. The visible actions
menu and touch selection use the same list.

## What moved while I was away?

Ask “How many transfers finished in the last hour?” from **Commands**. The terminal answers and
opens the hourly chart. You can also open **Stats** and pick the last hour, day or week. **Data
received** tells you how much came in over that period. The chart shows when it arrived. Select
**Verified transfers** to count finished files. Select **Transfer time** to see how long the library
spent receiving data. Two episodes downloading over the same ten minutes count as ten minutes. A tap
or an arrow key reveals the exact reading for an interval.
[Try Library stats](night-shift-demo.html#stats)

Coverage tells you how much of your collection is on disk right now. In the sample library, getting
the missing episode of _Signal House_ takes it from 11 of 14 copies to 12 of 14. Watch the bytes
arrive, then watch the episode appear in **Verified deliveries**. Its jacket opens episode eight on
the shelf. Removing a file later changes coverage and keeps its delivery receipt.

Apple's chart design team starts with the question a reader wants answered. That informed the single
chart here, with totals in view and individual readings available on demand. Netflix moved frequent
destinations into the top navigation and brought facts about each title closer to the title itself.
In Night Shift the same jacket, episode name and navigation follow you from Stats back to the
library, in both Night and Print.
[Apple’s chart design session](https://developer.apple.com/videos/play/wwdc2022/110340/) ·
[Netflix’s TV redesign](https://about.netflix.com/en/news/unveiling-our-innovative-new-tv-experience)

## Playfulness with a job to do

The owner can hang the same four jackets against dark ink in **Night** or warm paper in **Print**.
Remember the choice on return. Each jacket lends the controls one accent, from the apricot of
_Signal House_ to the ice blue of _Low Orbit_. Strong condensed lettering identifies the series at a
glance. The serif on the _Signal House_ jacket leaves room for the beam from the lighthouse.

Turning to the next title moves the outgoing artwork aside and brings the incoming lettering in a
line at a time. The light crosses the lighthouse lamp once and settles. A command has a different
rhythm. The reply appears by the prompt, and the film strip fills as the selected copy reports
progress. When the last episode lands, its check mark settles into the open slot and the count
changes to eight. The arrival stays in Activity for someone who comes back tomorrow. Reduced motion
shows the same readings, selections and receipts immediately.

The agent can be companionable and brief. After a successful change, “Episode 3 goes first” says
enough. When a download stalls, “75% downloaded. Last new data Tuesday. I’ll keep the partial copy”
tells someone why waiting makes sense. If Hoardarr needs help, put the actual choices in the reply.
If the connection drops mid-command, keep the words visible, mark the outcome as unknown, and
recover the receipt on reconnect. Direct controls work when the model is offline and the library
service is reachable.

## What earns the first release

Ship the season row, the scoped prompt, **Get again**, and the verified arrival together. The same
compact title card should work for a movie. Follow with series instructions, episode exceptions and
bulk actions. Keep transfer evidence and operator reference a shortcut away. The earlier walkthrough
found a delivered episode with a detailed history and no action for getting it back. Give the owner
that action inside the episode they already found.
[Walkthrough and implementation sequence](live-library-terminal.md)

Test with someone who has never used Hoardarr and someone who tends a large library. Start them with
seven episodes and a gap, let them put the app down, then ask them to come back. Can they find what
arrived without remembering their original words? Can they predict whether Hoardarr intends to get
season 2? Can they change that answer while keeping season 1? Before a bulk removal, ask which files
they expect to disappear. Compare their answer with the resulting receipts. Run the same tasks with
touch and keyboard. Ask which moment felt satisfying and which made them hesitate. A wrong
prediction about what gets fetched or removed is a design defect even when the person finished
quickly.

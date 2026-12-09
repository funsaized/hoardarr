// The library commits its state synchronously. These short optical transitions run on top of it.
(() => {
  if (!Element.prototype.animate) return;

  const feature = document.querySelector("#feature");
  const art = feature.querySelector(".feature-image");
  const title = document.querySelector("#feature-title");
  const holdings = document.querySelector("#feature-holdings");
  const log = document.querySelector("#reply");
  const activity = document.querySelector("#activity");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const easeOut = "cubic-bezier(.19,1,.32,1)";
  const easeSplice = "cubic-bezier(.55,.04,.21,1)";
  const playing = new Set();
  const decoded = new Map();
  let selectedId, preparedLayer, waitingLayer, previousSlots, previousActivity;
  let sceneVersion = 0;
  let ready = false;

  function motionAllowed() {
    return !reduced.matches && !document.hidden;
  }

  function play(node, keyframes, duration, delay = 0, easing = easeOut) {
    if (!node || !motionAllowed()) return;
    const animation = node.animate(keyframes, { duration, delay, easing, fill: "backwards" });
    playing.add(animation);
    animation.finished.then(() => playing.delete(animation), () => playing.delete(animation));
    return animation;
  }

  function stopAll() {
    sceneVersion++;
    for (const animation of playing) animation.cancel();
    feature.querySelectorAll("[data-outgoing-art]").forEach((layer) => layer.remove());
    preparedLayer = waitingLayer = null;
  }

  reduced.addEventListener("change", stopAll);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopAll();
  });

  function decodeBackground(background) {
    const url = background.match(/^url\(["']?(.+?)["']?\)$/)?.[1];
    if (!url) return Promise.resolve();
    if (!decoded.has(url)) {
      const image = new Image();
      image.src = url;
      decoded.set(url, image.decode().catch(() => {}));
    }
    return decoded.get(url);
  }

  // Capture runs before the shell changes its theme. Keep the old artwork registered to the
  // same crop, even if another selection arrives partway through the outgoing exposure.
  document.addEventListener("nightshift:selection", ({ detail }) => {
    if (!ready || selectedId === detail.id || !motionAllowed()) return;
    if (waitingLayer?.isConnected) {
      preparedLayer = waitingLayer;
      return;
    }
    const style = getComputedStyle(art);
    const layer = document.createElement("div");
    layer.dataset.outgoingArt = "";
    layer.setAttribute("aria-hidden", "true");
    Object.assign(layer.style, {
      position: "absolute",
      inset: "0",
      pointerEvents: "none",
      zIndex: style.zIndex,
      backgroundImage: style.backgroundImage,
      backgroundPosition: style.backgroundPosition,
      backgroundSize: style.backgroundSize,
      backgroundRepeat: style.backgroundRepeat,
      transform: style.transform,
      maskImage: "linear-gradient(107deg, transparent 44%, black 55%)",
      maskSize: "270% 100%",
      maskPosition: "100% 0",
    });
    art.after(layer);
    // Crossing the shelf quickly can interrupt two wipes in succession. The two most recent
    // plates carry the blend; earlier exposures can leave the compositor.
    const older = [...feature.querySelectorAll("[data-outgoing-art]")].slice(2);
    older.forEach((plate) => plate.remove());
    preparedLayer = layer;
  }, true);

  function revealText(lead = 0) {
    const lines = title.children.length ? [...title.children] : [title];
    lines.forEach((line, index) => {
      play(
        line,
        [
          { opacity: 0, translate: "0 .2em", clipPath: "inset(0 -.09em 22% -.09em)" },
          { opacity: 1, translate: "0 0", clipPath: "inset(-.15em -.09em -.18em -.09em)" },
        ],
        440,
        lead + 45 * index,
      );
    });
    for (const [i, node] of [document.querySelector("#feature-meta"), holdings].entries()) {
      play(
        node,
        [
          { opacity: .1, translate: "0 4px" },
          { opacity: 1, translate: "0 0" },
        ],
        300,
        lead + 40 + 45 * i,
      );
    }
  }

  async function splice(layer, version) {
    // Keep the old plate opaque until the incoming image can actually be painted.
    waitingLayer = layer;
    await decodeBackground(getComputedStyle(art).backgroundImage);
    if (version !== sceneVersion || !layer.isConnected || !motionAllowed()) return;
    waitingLayer = null;
    const wipe = play(
      layer,
      [
        { maskPosition: "100% 0", opacity: 1 },
        { maskPosition: "0% 0", opacity: .86 },
      ],
      480,
      0,
      easeSplice,
    );
    wipe?.finished.then(() => layer.remove(), () => layer.remove());
    play(art, [
      { transform: "scale(1.045) translateX(1%)" },
      { transform: "scale(1) translateX(0)" },
    ], 680);
  }

  function land(slots) {
    let count = 0;
    slots.forEach((slot, i) => {
      if (previousSlots?.[i] !== "working" || slot.dataset.state !== "local") return;
      const delay = Math.min(count++ * 38, 130);
      play(
        slot,
        [
          { boxShadow: "inset 0 -36px 0 rgba(157,226,185,.56)", translate: "0 -3px" },
          { boxShadow: "inset 0 -3px 0 rgba(157,226,185,.85)", translate: "0 1px", offset: .62 },
          { boxShadow: "inset 0 0 0 transparent", translate: "0 0" },
        ],
        560,
        delay,
      );
      const mark = slot.querySelector(".episode-mark");
      if (mark) {
        mark.style.display = "inline-block";
        play(
          mark,
          [
            { opacity: 0, transform: "scale(.55)" },
            { opacity: 1, transform: "scale(1.2)", offset: .66 },
            { opacity: 1, transform: "scale(1)" },
          ],
          320,
          delay + 76,
        );
      }
    });
    if (count) {
      play(
        holdings,
        [{ translate: "0 4px", opacity: .48 }, { translate: "0 0", opacity: 1 }],
        380,
        75,
      );
    }
  }

  function updateActivity() {
    const next = new Map();
    const top = activity.getBoundingClientRect().top;
    for (const row of activity.querySelectorAll(".activity-row")) {
      const key = [
        row.dataset.eventItem,
        row.dataset.index,
        row.querySelector("time")?.dateTime,
        row.textContent,
      ].join("/");
      const y = row.getBoundingClientRect().top - top;
      next.set(key, y);
      if (!ready || !previousActivity) continue;
      if (!previousActivity.has(key)) {
        play(row, [{ translate: "0 -7px", opacity: 0 }, { translate: "0 0", opacity: 1 }], 330);
      } else if (previousActivity.size && !previousActivity.has(next.keys().next().value)) {
        const distance = previousActivity.get(key) - y;
        if (Math.abs(distance) > 1) {
          play(row, [{ translate: "0 " + distance + "px" }, { translate: "0 0" }], 320);
        }
      }
    }
    previousActivity = next;
  }

  document.addEventListener("nightshift:selection", ({ detail }) => {
    const slots = [...document.querySelectorAll("#detail .episode")];
    if (selectedId !== detail.id) {
      selectedId = detail.id;
      const version = ++sceneVersion;
      const layer = preparedLayer;
      preparedLayer = null;
      if (layer) {
        revealText(135);
        void splice(layer, version);
      }
    } else if (ready) land(slots);
    previousSlots = slots.map((slot) => slot.dataset.state);
    updateActivity();
  });

  function start() {
    ready = true;
    const version = sceneVersion;
    document.fonts.ready.then(() => {
      if (sceneVersion === version && motionAllowed()) revealText();
    });
    // The transcript renderer replaces even unchanged rows. Each child-list mutation is one
    // committed turn, so only the tail enters, including identical commands replayed in a row.
    new MutationObserver((records) => {
      const tail = [...log.children].slice(-records.length);
      for (const row of tail) {
        const owner = row.querySelector(".owner-line");
        play(owner, [{ opacity: .15, translate: "-6px 0" }, { opacity: 1, translate: "0 0" }], 200);
        play(
          row.querySelector(".agent-line"),
          [
            { opacity: .16, translate: "0 6px" },
            { opacity: 1, translate: "0 0" },
          ],
          310,
          owner ? 50 : 0,
        );
      }
    }).observe(log, { childList: true });
  }

  if (document.readyState === "complete") start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();

// A film strip exposes only the fraction reported for the selected copy. Its position settles
// on each reading and holds there until the next one, even if the source falls silent.
(() => {
  const host = document.getElementById("signal-instrument");
  if (!host) return;

  host.innerHTML = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 42" width="180" height="42"
      role="img" focusable="false" preserveAspectRatio="xMinYMid meet"
      style="max-width:100%;height:auto;display:block">
      <style>
        #signal-instrument svg { --lamp:#ffb784; }
        #signal-instrument [data-phase="local"] { --lamp:#b8dfc9; }
        #signal-instrument .readout {
          font: 500 10.5px var(--mono, ui-monospace, monospace);
          fill:#f2e9db; letter-spacing:.018em;
        }
        #signal-instrument .number { font-variant-numeric:tabular-nums; fill:var(--lamp); }
        #signal-instrument .aperture { transform-origin:0 0; }
        #signal-instrument .gate, #signal-instrument .aperture { transition:none; }
        @media (prefers-reduced-motion:no-preference) {
          #signal-instrument [data-glide="true"] :is(.gate,.aperture) {
            transition: transform 230ms cubic-bezier(.22,.74,.25,1);
          }
          #signal-instrument [data-phase="verifying"][data-visible="true"] .verify-lamp {
            animation:ns-inspection 1.25s ease-in-out infinite alternate;
          }
        }
        @keyframes ns-inspection { from {opacity:.55} to {opacity:1} }
      </style>
      <defs>
        <pattern id="ns-perforations" x="0" y="0" width="6" height="3"
          patternUnits="userSpaceOnUse">
          <rect x="1" y=".6" width="2.6" height="1.8" rx=".45" fill="#bea589"/>
        </pattern>
        <pattern id="ns-unexposed" width="15" height="12" patternUnits="userSpaceOnUse">
          <rect x="1.4" y="1" width="12.2" height="10" rx=".85"
            fill="#322f30" stroke="#665e59" stroke-width=".65"/>
        </pattern>
        <pattern id="ns-exposure" width="15" height="12" patternUnits="userSpaceOnUse">
          <rect x="1.4" y="1" width="12.2" height="10" rx=".85" fill="var(--lamp)" opacity=".83"/>
          <path d="M3 2.5h9" stroke="#fff7e9" stroke-opacity=".6" stroke-width=".6"/>
        </pattern>
        <clipPath id="ns-meter-window"><rect class="aperture" width="180" height="12"/></clipPath>
      </defs>
      <text class="readout caption" x=".25" y="10"></text>
      <text class="readout number" x="179.75" y="10" text-anchor="end"></text>
      <g transform="translate(0 17)">
        <rect x=".4" y=".4" width="179.2" height="23.2" rx="1.4"
          fill="#211f21" stroke="#776c60" stroke-width=".8"/>
        <rect x="1" y="2.2" width="178" height="2" fill="url(#ns-perforations)" opacity=".75"/>
        <g transform="translate(0 6)">
          <rect width="180" height="12" fill="url(#ns-unexposed)"/>
          <rect width="180" height="12" fill="url(#ns-exposure)" clip-path="url(#ns-meter-window)"/>
          <g class="gate">
            <path d="M0 -2v16" stroke="#fff5dd" stroke-width="1.1"/>
            <path d="M-2.1 -3h4.2L0 .2Z" fill="#fff5dd"/>
          </g>
        </g>
        <rect x="1" y="20" width="178" height="2.4" fill="url(#ns-perforations)" opacity=".75"/>
      </g>
      <circle class="verify-lamp" cx="175" cy="6.4" r="2.3" fill="var(--lamp)"/>
    </svg>`;

  const svg = host.querySelector("svg");
  const aperture = svg.querySelector(".aperture");
  const gate = svg.querySelector(".gate");
  const number = svg.querySelector(".number");
  const caption = svg.querySelector(".caption");
  const lamp = svg.querySelector(".verify-lamp");
  const labels = {
    removed: "Previously removed",
    wanted: "Awaiting request",
    queued: "Request queued",
    downloading: "Downloading",
    verifying: "Verifying copy",
    local: "Verified on disk",
  };
  let last = null;
  host.hidden = true;

  function paint({ detail }) {
    if (!detail || !Object.hasOwn(labels, detail.phase)) return;
    const { phase, scope } = detail;
    const percent = Number.isFinite(detail.percent)
      ? Math.min(100, Math.max(0, detail.percent))
      : null;
    const sameCopy = last !== null && scope === last.scope;
    // Entering verification has no new byte reading. Retain the measured position if we saw it.
    let fraction = 0;
    if (phase === "local") fraction = 1;
    else if (phase === "downloading" && percent !== null) fraction = percent / 100;
    else if (phase === "verifying" && sameCopy) fraction = last.fraction;
    const glide = !document.hidden && sameCopy && last.phase === "downloading" &&
      phase === "downloading" && fraction > last.fraction;

    svg.dataset.glide = String(glide);
    svg.dataset.phase = phase;
    svg.dataset.visible = String(!document.hidden);
    aperture.style.transform = `scaleX(${fraction})`;
    gate.style.transform = `translateX(${(180 * fraction).toFixed(2)}px)`;
    gate.style.visibility = phase === "downloading" && percent !== null ? "visible" : "hidden";
    lamp.style.visibility = phase === "verifying" || phase === "queued" ? "visible" : "hidden";
    number.textContent = phase === "downloading" && percent !== null
      ? `${Math.round(percent)}%`
      : "";
    caption.textContent = labels[phase];
    svg.setAttribute("aria-label", [labels[phase], number.textContent].filter(Boolean).join(", "));
    last = { scope, phase, fraction };
    host.hidden = false;
  }

  function syncVisibility() {
    svg.dataset.visible = String(!document.hidden);
    svg.dataset.glide = "false";
  }
  document.addEventListener("nightshift:copy", paint);
  document.addEventListener("visibilitychange", syncVisibility);
  window.addEventListener("pageshow", syncVisibility);
})();

import { freshDecisions, input, isEditor, published, start, tick, top } from "./model.mjs";
import { attach, freshness } from "./shared.mjs";

import { render } from "./view.mjs";
import { Decoder } from "./input.mjs";
const sharedRuntime = typeof Deno !== "undefined";
const { Session } = sharedRuntime ? {} : await import("./session.mjs");
const env = sharedRuntime
  ? Object.fromEntries(
    ["SSH_TTY", "NO_COLOR", "COLORTERM", "TERM", "HOARDARR_SYNC"].flatMap((key) => {
      const value = Deno.env.get(key);
      return value === undefined ? [] : [[key, value]];
    }),
  )
  : process.env;
const size = () => (sharedRuntime ? Deno.consoleSize() : process.stdout);
const encoder = new TextEncoder();
function options(args) {
  const strings = ["session", "preset", "motion", "delay", "color", "socket"];
  const flags = [
    "owner",
    "installed",
    "commands",
    "ascii",
    "plain",
    "ssh",
    "resume",
    "mouse",
    "sync",
    "no-sync",
  ];
  const values = Object.create(null);
  for (let i = 0; i < args.length; i++) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(args[i]);
    if (!match) throw Error("Expected a terminal option");
    const [, key, inline] = match;
    if (strings.includes(key)) {
      const value = inline ?? args[++i];
      if (value === undefined || value.startsWith("--")) throw Error("Missing --" + key + " value");
      values[key] = value;
    } else if (flags.includes(key) && inline === undefined) values[key] = true;
    else throw Error("Unknown terminal option");
  }
  return values;
}
const o = options(sharedRuntime ? Deno.args : process.argv.slice(2));
if (sharedRuntime !== !!o.socket) throw Error("Use terminal/hoardarr to launch this mode");
const installed = o.owner || o.installed;
if (installed && (!sharedRuntime || o.commands || !o.session)) {
  throw Error("Use the installed launcher");
}
const episode = o.owner
  ? await import("./owner.mjs")
  : o.commands && sharedRuntime
  ? await import("./commands.mjs")
  : null;
function stopParent() {
  if (sharedRuntime) Deno.kill(Deno.ppid, "SIGTSTP");
  else process.kill(process.ppid, "SIGTSTP");
}
async function writeChunk(bytes, complete) {
  if (!sharedRuntime) return process.stdout.write(bytes, complete);
  while (bytes.length) bytes = bytes.subarray(await Deno.stdout.write(bytes));
  complete();
}
const newName = () => "friday-" + process.getBuiltinModule("crypto").randomBytes(5).toString("hex");
const decoder = new Decoder();
let connection,
  m,
  session,
  previous,
  base,
  alarm,
  escape,
  suspended = false,
  blocked = false,
  writingSince = 0,
  pending = false,
  displayed = null,
  lastKey,
  lastTime,
  plain = false;
let connecting = false;
function startReader() {
  if (!connection || connecting || m.exit) return;
  connecting = true;
  void connection.start();
}
function launch(name, preset) {
  session = o.socket ? null : new Session(name);
  let saved = session?.read();
  if (
    !["friday", "busy", "quiet", "empty", "offline", ...(o.socket ? ["shared"] : [])].includes(
      preset,
    ) ||
    !Number.isFinite(Number(o.delay || 550))
  ) {
    throw Error("Check --preset or --delay");
  }
  m = start(saved || freshDecisions(preset), {
    delay: Number(o.delay || 550),
    motion: o.motion,
    ssh: o.ssh || !!env.SSH_TTY,
    ascii: o.ascii,
    mouse: o.mouse,
    resume: o.resume,
    color: "NO_COLOR" in env ? "mono" : o.color ||
      (["truecolor", "24bit"].includes(env.COLORTERM) || env.TERM?.endsWith("-direct")
        ? "true"
        : "256"),
  });
  base = performance.now();
  m.dir = session?.dir;
  m.plain = o.plain;
  if (m.plain) m.intro = null;
  const { columns, rows } = size();
  m.w = columns || 80;
  m.h = rows || 24;
  if (o.socket) {
    m.installed = !!installed;
    m.owner = !!o.owner;
    m.modeOverride = o.motion;
    if (installed) {
      const root = o.socket.slice(0, o.socket.lastIndexOf("/"));
      const st = Deno.lstatSync(root);
      const socket = Deno.lstatSync(o.socket);
      if (
        !Deno.uid() || !st.isDirectory || st.uid !== Deno.uid() || (st.mode & 0o777) !== 0o700 ||
        Deno.realPathSync(root) !== root || !socket.isSocket || socket.uid !== st.uid ||
        (socket.mode & 0o077)
      ) {
        throw Error("Use the private installation socket");
      }
      const stem = root + "/use-";
      if (!/^[a-zA-Z0-9_-]{1,40}$/.test(o.session)) throw Error("Choose a simple session name");
      const original = o.session;
      for (let i = 0; i < 32; i++) {
        const lock = Deno.openSync(stem + o.session, { create: true, write: true, mode: 0o600 });
        if (lock.tryLockSync(true)) {
          m.sessionLock = lock;
          break;
        }
        lock.close();
        o.session = original.slice(0, 33) + "-" + (i + 2);
      }
      if (!m.sessionLock) throw Error("Too many terminals");
      m.sessionName = o.session;
    }
    connection = attach(
      m,
      o.socket,
      o.session,
      () => step([]),
      () => performance.now() - base,
    );
    if (episode) {
      m.commands = episode.commands(m, o.socket, o.session, connection.save, () => step([]));
    }
    previous = null;
    return;
  }
  if (!saved) {
    m.d.visited = Date.now();
    session.save(m.d);
  }
  if (
    saved &&
    Date.now() - saved.visited >= 604800000 &&
    !m.d.pin &&
    !o.resume &&
    m.mode === "First"
  ) {
    m.intro = { start: 0 };
  }
  if (saved && m.intro && Date.now() - saved.visited >= 604800000) {
    m.d.visited = Date.now();
    m.dirty = true;
  }
  recheck();
  previous = null;
}
function recheck() {
  if (m.d.receipt) {
    try {
      if (JSON.stringify(session.receipt(m.d)) !== JSON.stringify(m.d.receipt)) throw Error();
    } catch {
      m.d.receipt = null;
      m.d.block = true;
      m.notice = "Copy changed · verification required";
      m.dirty = true;
    }
  }
}
function draw() {
  if (suspended) return;
  if (blocked) {
    pending = true;
    // A page or sample can arrive while the first chunk is in flight.
    // Reduce motion only after the write spans two local frame intervals.
    if (m.intro && performance.now() - writingSince >= 80) m.intro.still = true;
    return;
  }
  if (m.shared) m.fresh = freshness(m);
  let next = render(m);
  let out = next.ansi(previous);
  if (m.plain) {
    if (!plain) out = "\x1b[?1049l\x1b[?7h\x1b[?25h";
    else out = "";
    if (!previous || next.text() !== previous.text()) {
      out += "\r\n" + next.text().replaceAll("\n", "\r\n") + "\r\n";
    }
  } else if (plain) out = "\x1b[?1049h\x1b[?7l\x1b[?25l" + next.ansi();
  if (out && !m.plain && env.HOARDARR_SYNC === "1") {
    out = "\x1b[?2026h" + out + "\x1b[?2026l";
  }
  if (o.mouse && (!previous || plain !== m.plain)) {
    out = (m.plain ? "\x1b[?1000l\x1b[?1006l" : "\x1b[?1006h\x1b[?1000h") + out;
  }
  plain = m.plain;
  const shown = m.intro || null;
  if (!out) {
    previous = next;
    displayed = shown;
    return;
  }
  // At most one chunk in flight. Never diff a new screen against a partial one.
  blocked = true;
  writingSince = performance.now();
  const bytes = encoder.encode(out);
  let index = 0;
  function send() {
    if (index < bytes.length) {
      let start = index;
      index += 4096;
      writeChunk(bytes.subarray(start, index), send);
    } else {
      previous = next;
      displayed = shown;
      blocked = false;
      if (suspended) {
        stopParent();
        return;
      }
      // A queued edit has already painted. Start fetching the list without
      // waiting for the no-input startup timer.
      startReader();
      if (pending) {
        pending = false;
        draw();
      }
    }
  }
  send();
}
function schedule() {
  if (alarm !== undefined) clearTimeout(alarm);
  if (suspended) return;
  const due = [],
    t = m.now,
    r = m.route;
  if (m.intro && !m.intro.persistent) {
    let elapsed = t - m.intro.start;
    let interval = m.intro.still ? 400 : m.ssh ? 800 : 40;
    let at = m.intro.start + (Math.floor(elapsed / interval) + 1) * interval;
    due.push(Math.min(at, m.intro.start + (m.intro.still ? 400 : 1920)));
  }
  if (!m.ready) due.push(m.readyAt);
  if (m.turn) due.push(m.turn.due);
  if (m.checked !== undefined && t <= m.checked + 15000) due.push(m.checked + 15001);
  for (let item of [r, ...m.stack]) {
    if (item.sources < 3) due.push(item.since + [120, 450, 2000][item.sources]);
  }
  if (!m.d.receipt && !m.d.block && !m.lost && m.d.pin) due.push(m.nextStage);
  if (m.mode !== "Still" && (t - m.arrival < 240 || t - m.pulse < 480)) {
    due.push(t + (m.ssh ? 100 : 40));
  }
  if (top(m)?.live && !top(m).help && !top(m).fetching) due.push(top(m).due);
  let next = Math.min(...due);
  if (Number.isFinite(next)) {
    alarm = setTimeout(() => step([]), Math.max(1, next - (performance.now() - base)));
  }
}
function step(events) {
  const now = performance.now() - base;
  if (session && (events.length || m.now >= m.nextStage)) {
    const newer = session.read();
    if (newer.rev !== m.d.rev) {
      m.d = newer;
      m.lost = !!newer.pending;
      if (top(m)?.kind === "Confirm") {
        m.stack.pop();
        events = [];
      }
      m.notice = "Another terminal changed choices · review again";
    }
  }
  let prior = m.d.stage;
  tick(m, now);
  m.commands?.tick?.(now);
  if (m.d.stage === 5 && prior === 4) {
    try {
      session.stage(m.d);
    } catch {
      published(m, null);
    }
  }
  const pointerOnly = events.every((e) => e.key === "Mouse");
  for (let [i, e] of events.entries()) {
    if (e.key === "^Z") return suspend();
    if (i && e.stamp) e.stamp = null;
    if (e.key === "Mouse") {
      // Hit-test the completed frame. Never interpret a click against a
      // resized list, a dialog opened by an earlier key, or a partial write.
      if (
        !blocked &&
        pointerOnly &&
        previous?.generation === m.gen &&
        previous.w === m.w &&
        previous.h === m.h
      ) {
        input(m, { ...e, target: previous.hit(e.x, e.y) });
      }
      continue;
    }
    const key = e.text || e.key;
    if (
      key === lastKey &&
      now - lastTime < 140 &&
      (!isEditor(top(m)) || key === "Enter") &&
      !["Down", "Up", "Left", "Right", "j", "k"].includes(key)
    ) {
      lastTime = now;
      continue;
    }
    lastKey = key;
    lastTime = now;
    if (top(m)?.kind === "Episode") {
      e.deliberate = events.length === 1 && !blocked &&
        previous?.episode ===
          [top(m).phase, top(m).i, !!top(m).yes, top(m).stamp, top(m).scroll, !!top(m).checked]
            .join(":");
    }
    input(m, e);
    if (m.reset) {
      launch(newName(), m.reset);
      m.notice = "New Demo · " + session.name;
      break;
    }
    if (m.exit) break;
  }
  m.commands?.syncStats?.();
  if (m.d.pin && !m.lost && !Number.isFinite(m.nextStage)) m.nextStage = m.now + m.beat;
  if (top(m)?.kind === "Receipt") recheck();
  if (m.publish) {
    try {
      published(m, m.d.alternate ? session.publish(m.d) : session.receipt(m.d));
    } catch {
      published(m, null);
    }
  }
  if (m.dirty && session) {
    if (!session.save(m.d)) {
      m.d = session.read();
      m.stack = [];
      m.notice = "Changed elsewhere · review again";
    }
    m.dirty = false;
  }
  if (m.exit) {
    connection?.close();
    if (alarm !== undefined) clearTimeout(alarm);
    if (escape !== undefined) clearTimeout(escape);
    if (sharedRuntime) Deno.exit(0);
    process.stdin.pause();
    process.exitCode = 0;
    return;
  }
  connection?.sync(events.length > 0);
  draw();
  schedule();
}
function receive(bytes, flush = false) {
  if (escape !== undefined) clearTimeout(escape);
  let events = decoder.feed(bytes, displayed ?? (previous ? null : m.intro), flush);
  if (!o.mouse) events = events.filter((e) => e.key !== "Mouse");
  if (decoder.buf.startsWith("\x1b") && !decoder.buf.startsWith("\x1b[200~")) {
    escape = setTimeout(() => receive(new Uint8Array(), true), 55);
  }
  // A terminal without bracketed paste may send a whole line, including CR.
  if (
    events.length > 1 &&
    events.some((e) => e.key === "Text") &&
    events.some((e) => e.key === "Enter" || e.key === "^J")
  ) {
    events = [
      {
        key: "Paste",
        stamp: events[0].stamp,
        text: events.map((e) => e.text ?? (["Enter", "^J"].includes(e.key) ? "\n" : "")).join(""),
      },
    ];
  }
  if (events.length) step(events);
}
function resize() {
  const { columns, rows } = size();
  m.w = columns || 80;
  m.h = rows || 24;
  if (["Confirm", "Episode"].includes(top(m)?.kind)) top(m).yes = false;
  previous = null;
  step([]);
}

function suspend() {
  if (suspended) return;
  suspended = true;
  if (alarm !== undefined) clearTimeout(alarm);
  if (escape !== undefined) clearTimeout(escape);
  pending = false;
  if (!blocked) stopParent();
}

// fg sends SIGCONT to the whole process group, before the supervisor can
// restore raw mode. Wait for its explicit ready signal before painting.
function resume() {
  suspended = false;
  resize();
}

launch(o.session || o.preset || "friday", o.socket ? "shared" : o.preset || "friday");
if (sharedRuntime) {
  Deno.addSignalListener("SIGWINCH", resize);
  Deno.addSignalListener("SIGTSTP", suspend);
  Deno.addSignalListener("SIGUSR2", resume);
  // Arm the read before initializing general timers and socket I/O.
  // The first access to setTimeout on the pinned runtime costs 6–8 ms.
  // Let a queued key paint first, even when the service is busy starting.
  AbortSignal.timeout(9).addEventListener("abort", () => {
    if (m.exit) return;
    if (!previous && !blocked) step([]);
    startReader();
  }, { once: true });
  const bytes = new Uint8Array(16384);
  for (;;) {
    const n = await Deno.stdin.read(bytes);
    if (n === null) {
      connection.close();
      Deno.exit(0);
    }
    receive(bytes.subarray(0, n));
  }
} else {
  process.stdin.on("data", receive);
  process.stdin.on("end", () => process.exit());
  process.stdout.on("resize", resize);
  process.on("SIGTSTP", suspend);
  process.on("SIGUSR2", resume);
  step([]);
}

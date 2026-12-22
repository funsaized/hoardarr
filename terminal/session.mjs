import fs from "node:fs";
const hash = (b) => process.getBuiltinModule("crypto").createHash("sha256").update(b).digest("hex");
export const payload = Buffer.from(
  "Hoardarr Demo\nRadio Salt (1986)\nSynthetic test bytes only.\n",
);
const path = "Movies/Radio Salt (1986)/Radio Salt (1986).mkv";
function directory(dir) {
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.uid !== process.getuid() || st.mode & 0o077) {
    throw Error("Unsafe Demo directory");
  }
  return dir;
}
function writeOnce(file, buf) {
  try {
    fs.writeFileSync(file, buf, { flag: "wx", mode: 0o600 });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
}
function read(file) {
  let st = fs.lstatSync(file);
  if (!st.isFile() || st.nlink !== 1 || st.size > 65536) throw Error("Unexpected Demo file");
  return fs.readFileSync(file);
}
export function verify(src, dst, release, key) {
  const a = read(src),
    b = read(dst),
    sha = hash(a);
  if (!a.equals(payload) || b.length !== a.length || hash(b) !== sha) {
    throw Error("Copy conflict · staging kept");
  }
  return {
    id: "radio",
    release,
    key,
    path,
    bytes: b.length,
    sha,
    manifest: hash(JSON.stringify([path, b.length, sha])),
  };
}
export class Session {
  constructor(name) {
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(name)) throw Error("Choose a simple Demo name");
    this.name = name;
    this.dir = directory(directory("/tmp/hoardarr-demo-" + process.getuid()) + "/" + name);
    this.file = this.dir + "/decisions.json";
  }
  read() {
    return fs.existsSync(this.file) ? JSON.parse(read(this.file)) : null;
  }
  save(d) {
    const lock = this.file + ".lock";
    fs.mkdirSync(lock);
    try {
      if ((this.read()?.rev ?? 0) !== d.rev) return false;
      const next = { ...d, rev: d.rev + 1 };
      const tmp = this.file + "." + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(next), { flag: "wx", mode: 0o600 });
      fs.renameSync(tmp, this.file);
      d.rev++;
      return true;
    } finally {
      fs.rmdirSync(lock);
    }
  }
  files(d) {
    let dest = directory(this.dir + "/Movies");
    directory(dest + "/Radio Salt (1986)");
    return [this.dir + "/source.bin", this.dir + "/" + path + (d.alternate ? ".demo-copy" : "")];
  }
  stage(d) {
    const [src, dst] = this.files(d);
    writeOnce(src, payload);
    if (d.conflict && !d.alternate) writeOnce(dst, Buffer.alloc(payload.length));
    writeOnce(dst, read(src));
  }
  publish(d) {
    this.stage(d);
    return this.receipt(d);
  }
  receipt(d) {
    const [src, dst] = this.files(d);
    let r = verify(src, dst, d.pin, d.key);
    r.path = dst.slice(this.dir.length + 1);
    r.manifest = hash(JSON.stringify([r.path, r.bytes, r.sha]));
    return r;
  }
}

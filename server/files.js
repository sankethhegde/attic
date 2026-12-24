// files.js — Phase 1C, milestone 4: browse real folders and stream real files.
// Every path from the client goes through safePath() first. Symlinks and junctions are left out of
// listings, and a file is only opened once its real location on disk is confirmed inside the share,
// so a link planted in a share can't lead out of it.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { under } = require('./safe-path');
const drives = require('./drives');

class FileError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const NOT_FOUND = what => new FileError(404, 'NOT_FOUND', `This ${what} doesn’t exist any more.`);
const INDEX_TTL = 30e3;   // how long one walk of a share is reused
const DRIVE_TTL = 10 * 60e3; // a whole drive takes far longer to read: refreshed behind the scenes after this
const INDEX_MAX = 200000; // files per share; past this a real database is due (the brief's SQLite step)
const TRASH = '~attic-trash';  // 0.14: where deleted files and folders wait, one per share, hidden from everyone
const TRASH_DAYS = 30;

// Media the browser may show in place (previews, the photo viewer, video playback), by extension, with
// the type it's served as. Nothing that can run script: no SVG, HTML or PDF. Everything else downloads.
const INLINE = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
  '.bmp': 'image/bmp', '.avif': 'image/avif', '.heic': 'image/heic',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.flac': 'audio/flac'
};

// Ids are stable across listings: the share and the path, so a reload can reselect the same file.
const fileId = (shareId, rel) => 'r:' + Buffer.from(shareId + '\n' + rel, 'utf8').toString('base64url');
function parseId(id) {
  if (typeof id !== 'string' || !id.startsWith('r:')) return null;
  const [shareId, rel] = Buffer.from(id.slice(2), 'base64url').toString('utf8').split('\n');
  return rel === undefined ? null : { shareId, rel };
}

// hidden: absolute paths never shown through a whole drive (Attic's own accounts and keys).
function createFiles(shares, safePath, { hidden = [] } = {}) {
  const byId = new Map(shares.map(s => [s.id, s]));

  // ---------- whole drives (0.15, drives.js) ----------
  const lower = p => path.resolve(p).toLowerCase();
  const within = (p, root) => p === root || p.startsWith(under(root));
  const nested = shares.filter(s => !s.wholeDrive).map(s => ({ id: s.id, name: s.name, at: lower(s.rootPath), depth: path.resolve(s.rootPath) }));
  const secret = hidden.map(lower);
  const absOf = (share, rel) => lower(rel ? path.join(share.rootPath, ...rel.split('/')) : share.rootPath);
  const isSecret = (share, rel) => !!share.wholeDrive && (drives.isDriveHidden(rel) || secret.some(h => within(absOf(share, rel), h)));
  // A path on a whole drive that's inside a share is that share's: one owner record, one place.
  function locate(shareId, rel) {
    const share = byId.get(shareId);
    if (!share || !share.wholeDrive || typeof rel !== 'string' || !rel || !safePath(shareId, rel)) return { shareId, rel };
    const at = absOf(share, rel), n = nested.find(x => within(at, x.at));
    if (!n) return { shareId, rel };
    const depth = path.relative(path.resolve(share.rootPath), n.depth).split(path.sep).length;
    return { shareId: n.id, rel: rel.split(/[\\/]/).slice(depth).join('/') };
  }
  // Reached some other way (a short name, "SHARED~1"): refused, so the share's rules can't be stepped round.
  function checkSeen(share, rel, what) {
    if (share.wholeDrive && rel && (isSecret(share, rel) || locate(share.id, rel).shareId !== share.id)) throw NOT_FOUND(what);
  }
  const FIXED = 'Windows needs this, so Attic won’t change it.';
  // Before moving or deleting something on a whole drive.
  function checkChange(share, rel) {
    if (!share.wholeDrive) return;
    if (drives.isFixed(rel)) throw new FileError(403, 'SYSTEM', FIXED);
    const at = absOf(share, rel), n = nested.find(x => within(x.at, at));
    if (n) throw new FileError(409, 'HAS_SHARE', `The shared folder ${n.name} is in here. Remove that share in Settings first.`);
    if (secret.some(h => within(h, at))) throw new FileError(403, 'SYSTEM', 'Attic keeps its own data in here, so it can’t be changed.');
  }
  // Before putting something new into a folder on one.
  function checkInto(share, rel) { if (share.wholeDrive && rel && drives.inSystem(rel)) throw new FileError(403, 'SYSTEM', FIXED); }

  function shareOrThrow(shareId) {
    const s = byId.get(shareId);
    if (!s) throw new FileError(404, 'NOT_FOUND', 'That share no longer exists.');
    return s;
  }
  async function realRoot(share) {
    try { return await fs.promises.realpath(share.rootPath); }
    catch (e) { throw new FileError(409, 'UNAVAILABLE', `${share.name} is unavailable. Check the drive is connected.`); }
  }
  async function confirmInside(root, target) {
    const real = await fs.promises.realpath(target);
    if (real !== root && !real.startsWith(under(root))) throw new FileError(403, 'FORBIDDEN', 'That path leads outside the share.');
    return real;
  }
  const joinRel = (a, b) => a ? a + '/' + b : b;
  const isTemp = n => /^~attic-[0-9a-f]+\.part$/.test(n);
  // 0.14: deleted items wait in a hidden folder at the top of their share for TRASH_DAYS, then go for good.
  const isTrash = n => n === TRASH;
  const isHidden = n => isTemp(n) || isTrash(n);
  function splitName(n) { const i = n.lastIndexOf('.'); return i > 0 ? { base: n.slice(0, i), ext: n.slice(i) } : { base: n, ext: '' }; }
  async function isEmptyDir(p) {
    try { return (await fs.promises.readdir(p)).filter(n => !isHidden(n)).length === 0; } catch (e) { return false; }
  }
  // What a failed move, rename or delete says.
  function moveError(e) {
    if (e instanceof FileError) return e;
    if (e.code === 'EPERM' || e.code === 'EBUSY' || e.code === 'EACCES') return new FileError(423, 'LOCKED', 'Windows won’t let Attic move this. A file in it may be open in another program.');
    if (e.code === 'ENOSPC') return new FileError(507, 'DISK_FULL', 'The drive is full.');
    if (e.code === 'ENOENT') return NOT_FOUND('item');
    return e;
  }
  function readError(e, what) {
    if (e instanceof FileError) return e;
    return e.code === 'EPERM' || e.code === 'EACCES' ? new FileError(403, 'FORBIDDEN', `Windows won’t let Attic open this ${what}.`) : NOT_FOUND(what);
  }
  // ---------- the index ----------
  const indexCache = new Map(); // shareId -> { at, files: [{ rel, size, modifiedAt }] }
  // Depth-first, one folder at a time, so a big share never has thousands of directory handles open.
  // An unplugged share, or a folder Windows won't open, simply contributes nothing.
  // Of a whole drive: the person's own files, without the shares on it, which have their own walk.
  let closed = false;
  async function walkShare(share) {
    let root;
    const whole = !!share.wholeDrive;
    try { root = await fs.promises.realpath(share.rootPath); } catch (e) { return []; }
    const files = [], stack = [''];
    while (stack.length && files.length < INDEX_MAX && !(whole && closed)) {
      const rel = stack.pop();
      let dirents;
      try { dirents = await fs.promises.readdir(rel ? path.join(root, ...rel.split('/')) : root, { withFileTypes: true }); } catch (e) { continue; }
      for (const d of dirents) {
        if (d.isSymbolicLink() || isHidden(d.name)) continue;
        const childRel = joinRel(rel, d.name);
        if (!safePath(share.id, childRel)) continue;
        if (whole && (d.isDirectory() ? drives.skipInIndex(childRel, d.name) || isSecret(share, childRel) || locate(share.id, childRel).shareId !== share.id : !drives.KEPT.test(d.name))) continue;
        if (d.isDirectory()) { stack.push(childRel); continue; }
        if (!d.isFile()) continue;
        try {
          const st = await fs.promises.stat(path.join(root, ...childRel.split('/')));
          files.push({ rel: childRel, size: st.size, modifiedAt: st.mtime.toISOString() });
        } catch (e) { /* vanished or locked */ }
      }
    }
    return files;
  }

  // A whole drive is read behind the scenes, one at a time: whoever asks gets what the last read found.
  let driveQueue = Promise.resolve();
  function readDrive(share) {
    let entry = indexCache.get(share.id);
    if (!entry) indexCache.set(share.id, entry = { at: 0, files: null, reading: false });
    if (entry.reading) return entry;
    entry.reading = true;
    driveQueue = driveQueue.then(() => walkShare(share)).then(list => { if (!closed) { entry.files = list; entry.at = Date.now(); } }, () => {}).then(() => { entry.reading = false; });
    return entry;
  }

  // The path as the disk spells it, relative to the share. Ownership is keyed and checked on this, never
  // on the client's spelling: Windows treats "Report.pdf" and "report.pdf" as one file.
  const canonical = (root, real) => path.relative(root, real).split(path.sep).join('/');

  // A folder the caller may see, checked inside the share on disk, or "not found".
  async function folderPath(share, shareId, rel, view) {
    const target = safePath(shareId, rel);
    if (!target) throw NOT_FOUND('folder');
    const root = await realRoot(share);
    let real;
    try {
      real = await confirmInside(root, target);
      if (!(await fs.promises.stat(real)).isDirectory()) throw NOT_FOUND('folder');
    } catch (e) { throw readError(e, 'folder'); }
    const canon = canonical(root, real);
    if (canon.split('/').some(isHidden)) throw NOT_FOUND('folder');   // the trash and uploads in flight
    checkSeen(share, canon, 'folder');
    if (!(await view.folderVisible(shareId, canon, () => isEmptyDir(real)))) throw NOT_FOUND('folder');
    return { dir: real, rel: canon };
  }

  return {
    FileError, parseId, locate,
    // Reads the whole drives now, before anyone asks. close(): this set of shares was replaced.
    warm() { for (const s of shares) if (s.wholeDrive) readDrive(s); },
    close() { closed = true; },

    // The folder as the caller may see it (view: ownership.view(session)), in the mock's shape minus
    // what the browser derives (ext, category). A folder the caller can't see is "not found", the same
    // answer as one that doesn't exist.
    async listFolder(shareId, rel, view) {
      const share = shareOrThrow(shareId);
      const { dir: target, rel: canon } = await folderPath(share, shareId, rel, view);
      rel = canon;
      let dirents;
      try { dirents = await fs.promises.readdir(target, { withFileTypes: true }); }
      catch (e) { throw readError(e, 'folder'); }
      const items = [];
      await Promise.all(dirents.map(async d => {
        if (d.isSymbolicLink() || !(d.isFile() || d.isDirectory()) || isHidden(d.name)) return; // links, junctions, devices, uploads in flight, the trash
        const childRel = joinRel(rel, d.name);
        if (!safePath(shareId, childRel)) return; // a name the API could never address again
        if (isSecret(share, childRel)) return;
        const childPath = path.join(target, d.name);
        if (d.isFile() ? !view.fileVisible(shareId, childRel) : !(await view.folderVisible(shareId, childRel, () => isEmptyDir(childPath)))) return;
        let st;
        try { st = await fs.promises.stat(childPath); } catch (e) { return; } // vanished or locked
        const rec = d.isFile() ? view.recordOf(shareId, childRel) : { ownerId: null, uploadedBy: null };
        items.push({ id: fileId(shareId, childRel), kind: d.isDirectory() ? 'folder' : 'file', share: shareId, path: rel, name: d.name,
          size: d.isDirectory() ? 0 : st.size, modifiedAt: st.mtime.toISOString(), ownerId: rec.ownerId, uploadedBy: rec.uploadedBy });
      }));
      return { share: { id: share.id, name: share.name }, path: rel, items };
    },

    // An upload, streamed to a temporary file in the destination folder and linked into place under a
    // name nobody has taken: an existing file is never overwritten, and a half-sent file never shows.
    // An upload's destination, checked: the folder as the disk spells it, and a temporary file in it for
    // the bytes (hidden from listings). Shared by the one-request upload below and the resumable one (4-2).
    async prepareUpload(shareId, folderRel, name, view) {
      const share = shareOrThrow(shareId);
      if (typeof name !== 'string' || !name || name.includes('/') || name.includes('\\')) throw new FileError(400, 'INVALID', 'Give the file a name.');
      if (/\.(lnk|tmp|crdownload|part)$/i.test(name) || isHidden(name)) throw new FileError(400, 'INVALID', 'This file type can’t be uploaded.');
      if (!safePath(shareId, joinRel(folderRel, name))) throw new FileError(400, 'INVALID', 'Windows can’t store a file with that name.');
      const { dir, rel } = await folderPath(share, shareId, folderRel, view);
      checkInto(share, rel);
      return { shareId, shareName: share.name, folderRel: rel, dir, name, temp: path.join(dir, `~attic-${crypto.randomBytes(8).toString('hex')}.part`) };
    },
    // Links a finished temporary file into place under a name nobody has taken ("photo (1).jpg"), so an
    // existing file is never overwritten. The temporary file stays for the caller to delete.
    async placeUpload(prep, temp = prep.temp) {
      const { ext, base } = splitName(prep.name);
      for (let n = 0; ; n++) {
        const finalName = n ? `${base} (${n})${ext}` : prep.name;
        const finalRel = joinRel(prep.folderRel, finalName);
        if (!safePath(prep.shareId, finalRel)) throw new FileError(400, 'INVALID', 'Windows can’t store a file with that name.');
        try { await fs.promises.link(temp, path.join(prep.dir, finalName)); return { rel: finalRel, name: finalName }; }
        catch (e) { if (e.code !== 'EEXIST' || n > 999) throw e; }
      }
    },

    // A folder inside another, for uploading a whole folder (9 Nov 2026). A folder of that name the caller
    // can see is used as it is, so a second upload of the same folder fills it up (files are never
    // overwritten: "photo (1).jpg"). One the caller can't see (another account's) is left alone and the
    // new one gets a free name, "Trip (1)". Resolves with the folder's path in the share.
    async makeFolder(shareId, parentRel, name, view) {
      const share = shareOrThrow(shareId);
      name = typeof name === 'string' ? name.trim() : '';
      if (!name || name === '.' || name === '..' || /[\\/]/.test(name) || isHidden(name)) throw new FileError(400, 'INVALID', 'Give the folder a name.');
      if (!safePath(shareId, joinRel(parentRel, name))) throw new FileError(400, 'INVALID', 'Windows can’t store a folder with that name.');
      const parent = await folderPath(share, shareId, parentRel, view);
      checkInto(share, joinRel(parent.rel, name));
      for (let n = 0; n <= 999; n++) {
        const cand = n ? `${name} (${n})` : name;
        const rel = joinRel(parent.rel, cand);
        if (!safePath(shareId, rel)) throw new FileError(400, 'INVALID', 'Windows can’t store a folder with that name.');
        const dir = path.join(parent.dir, cand);
        try { await fs.promises.mkdir(dir); }
        catch (e) {
          if (e.code === 'ENOSPC') throw new FileError(507, 'DISK_FULL', `${share.name} is full.`);
          if (e.code !== 'EEXIST') throw readError(e, 'folder');
          const st = await fs.promises.lstat(dir).catch(() => null);
          if (!st || !st.isDirectory()) continue; // a file (or a link) by that name: try the next name
        }
        try { return { rel: (await folderPath(share, shareId, rel, view)).rel }; }
        catch (e) { if (!(e instanceof FileError) || e.status !== 404) throw e; } // there, but not the caller's
      }
      throw new FileError(409, 'CONFLICT', 'Couldn’t find a free name for that folder.');
    },

    async saveUpload(shareId, folderRel, name, stream, view, limit) {
      const prep = await this.prepareUpload(shareId, folderRel, name, view);
      const share = { name: prep.shareName };
      const temp = prep.temp;
      let bytes = 0, out;
      try {
        // Settles only once the temp file is closed: Windows can neither link nor delete an open file.
        await new Promise((resolve, reject) => {
          let failure = null;
          const fail = e => { if (!failure) { failure = e; stream.unpipe(out); out.destroy(); } };
          out = fs.createWriteStream(temp, { flags: 'wx' });
          stream.on('data', c => { bytes += c.length; if (bytes > limit) fail(new FileError(413, 'TOO_LARGE', 'Too large. The limit is 20 GB per file.')); });
          // A browser that cancels or drops just closes the connection: the request ends incomplete.
          stream.on('close', () => { if (stream.complete === false) fail(new FileError(400, 'CANCELLED', 'Upload cancelled.')); });
          stream.on('error', () => fail(new FileError(400, 'CANCELLED', 'Upload cancelled.')));
          out.on('error', fail);
          out.on('close', () => failure ? reject(failure) : resolve());
          stream.pipe(out);
        });
        return Object.assign(await this.placeUpload(prep), { size: bytes });
      } catch (e) {
        if (e instanceof FileError) throw e;
        if (e.code === 'ENOSPC') throw new FileError(507, 'DISK_FULL', `${share.name} is full.`);
        throw readError(e, 'folder');
      } finally {
        fs.promises.unlink(temp).catch(() => {});
      }
    },

    // Every file in every available share, as the caller may see it: the index behind Photos, Videos,
    // Other and the Dashboard (milestone 6). One walk per share, kept for INDEX_TTL and dropped early by
    // forget() after an upload, so a large share isn't re-walked on every tab switch. Same rules as a
    // listing: no links or junctions, no uploads in flight, no names the API couldn't address again.
    async index(view) {
      const out = [];
      let generatedAt = Date.now();
      const reading = []; // whole drives not read yet: their files aren't in the answer
      for (const share of shares) {
        let entry = indexCache.get(share.id);
        if (share.wholeDrive) {
          if (!view.fileVisible(share.id, '')) continue;
          if (!entry || Date.now() - entry.at > DRIVE_TTL) entry = readDrive(share);
          if (!entry.files) { reading.push(share.name); continue; }
        } else if (!entry || Date.now() - entry.at > INDEX_TTL) {
          entry = { at: Date.now(), files: await walkShare(share) };
          indexCache.set(share.id, entry);
        }
        generatedAt = Math.min(generatedAt, entry.at);
        for (const f of entry.files) {
          if (!view.fileVisible(share.id, f.rel)) continue;
          const i = f.rel.lastIndexOf('/');
          const rec = view.recordOf(share.id, f.rel);
          out.push({ id: fileId(share.id, f.rel), kind: 'file', share: share.id, path: i < 0 ? '' : f.rel.slice(0, i), name: f.rel.slice(i + 1),
            size: f.size, modifiedAt: f.modifiedAt, ownerId: rec.ownerId, uploadedBy: rec.uploadedBy });
        }
      }
      return Object.assign({ generatedAt: new Date(generatedAt).toISOString(), entries: out }, reading.length ? { reading } : null);
    },
    // A whole drive keeps its last answer until it has been read again.
    forget(shareId) {
      for (const id of shareId ? [shareId] : [...indexCache.keys()]) {
        if (!(byId.get(id) || {}).wholeDrive) indexCache.delete(id);
        else if (indexCache.has(id)) indexCache.get(id).at = 0;
      }
    },

    // ---------- 0.14: move, rename and delete (PixHaven's "Move to/from Attic", and moving inside Attic) ----------
    // Only what the caller may change: canChange(share, rel) is asked for the file, or for every file inside a
    // folder (a device may change what it owns; the master anything). Nothing is ever overwritten.

    // A file or folder (not the share itself) the caller can see, as the disk spells it.
    async _item(shareId, rel, view) {
      const share = shareOrThrow(shareId);
      const target = safePath(shareId, rel);
      if (!target || target === safePath(shareId, '')) throw NOT_FOUND('item');
      const root = await realRoot(share);
      let real, st;
      try { real = await confirmInside(root, target); st = await fs.promises.lstat(real); }
      catch (e) { throw readError(e, 'item'); }
      const canon = canonical(root, real);
      if (canon.split('/').some(isHidden)) throw NOT_FOUND('item');
      checkSeen(share, canon, 'item');
      const isDir = st.isDirectory();
      if (isDir ? !(await view.folderVisible(shareId, canon, () => isEmptyDir(real))) : !view.fileVisible(shareId, canon)) throw NOT_FOUND(isDir ? 'folder' : 'file');
      return { share, root, real, rel: canon, isDir };
    },
    // Every file inside a folder (relative to the share), for the ownership checks and records.
    async _filesUnder(root, real) {
      const out = [], stack = [real];
      while (stack.length) {
        const dir = stack.pop();
        for (const d of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
          if (d.isSymbolicLink() || isTemp(d.name)) continue;
          const p = path.join(dir, d.name);
          if (d.isDirectory()) stack.push(p); else if (d.isFile()) out.push(canonical(root, p));
        }
      }
      return out;
    },
    _mayChange(it, files, canChange) {
      const list = it.isDir ? files : [it.rel];
      if (list.some(r => !canChange(it.share.id, r))) {
        throw new FileError(403, 'NOT_YOURS', it.isDir ? 'Some files in this folder belong to someone else, so it can’t be changed from here.' : 'This file belongs to someone else, so it can’t be changed from here.');
      }
    },
    // Puts src into destDir under a free name ("clip (1).mp4") and never overwrites anything, even something
    // that lands there at the same moment. Answers { name, across }: across = it went to another drive.
    //  - A file: a hard link under the new name (fails if the name is taken), then the old name goes.
    //    Drives without hard links (FAT, exFAT) fall back to check-then-rename.
    //  - A folder: rename, which Windows refuses onto an existing folder.
    //  - Another drive: _copyAcross.
    async _placeAt(srcReal, destDir, name, isDir, across) {
      const { base, ext } = isDir ? { base: name, ext: '' } : splitName(name);
      const taken = to => fs.promises.lstat(to).then(() => true, () => false);
      for (let n = 0; n <= 999; n++) {
        const cand = n ? `${base} (${n})${ext}` : name;
        const to = path.join(destDir, cand);
        try {
          if (!isDir) {
            try { await fs.promises.link(srcReal, to); }
            catch (e) {
              if (e.code === 'EEXIST') continue;
              if (e.code === 'EXDEV') return { name: await this._copyAcross(srcReal, destDir, name, isDir, across), across: true };
              if (await taken(to)) continue; // no hard links on this drive: check, then rename
              await fs.promises.rename(srcReal, to);
              return { name: cand, across: false };
            }
            try { await fs.promises.unlink(srcReal); }
            catch (e) { await fs.promises.unlink(to).catch(() => {}); throw e; } // the old name is locked: undo
            return { name: cand, across: false };
          }
          if (await taken(to)) continue;
          await fs.promises.rename(srcReal, to);
          return { name: cand, across: false };
        } catch (e) {
          if (e.code === 'EXDEV') return { name: await this._copyAcross(srcReal, destDir, name, isDir, across), across: true };
          throw moveError(e);
        }
      }
      throw new FileError(409, 'CONFLICT', 'Couldn’t find a free name.');
    },
    // Another drive: copy to a hidden temporary name, give it a free name, let the caller record the new
    // place (across.placed), then remove the original and tell the caller which old files went
    // (across.removed). A copy that fails is removed; an original that can't be fully removed (a file open
    // in another program) is reported, and what's left of it keeps its records.
    async _copyAcross(srcReal, destDir, name, isDir, across = {}) {
      const temp = path.join(destDir, `~attic-${crypto.randomBytes(8).toString('hex')}.part`);
      try { await fs.promises.cp(srcReal, temp, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true }); }
      catch (e) { await fs.promises.rm(temp, { recursive: true, force: true }).catch(() => {}); throw moveError(e); }
      let placed;
      try { placed = await this._placeAt(temp, destDir, name, isDir); }
      catch (e) { await fs.promises.rm(temp, { recursive: true, force: true }).catch(() => {}); throw e; }
      if (across.placed) await across.placed(placed.name);
      await fs.promises.rm(srcReal, { recursive: true, force: true }).catch(() => {});
      const left = await fs.promises.lstat(srcReal).then(() => true, () => false);
      if (across.removed) await across.removed();
      if (left) throw new FileError(423, 'PARTLY_MOVED', 'It was copied to the new place, but some files are open in another program, so they’re still in the old place too.');
      return placed.name;
    },

    // Moves (and/or renames) a file or folder into a folder the caller can see, in this share or another one.
    // toFolderRel undefined: stay in the same folder (a rename). Answers where it ended up and every file's old
    // and new place, so ownership records can follow. hooks.copied(moved) / hooks.removed(oldRels) are called
    // instead when it goes to another drive (copy, then remove), so the records never lag behind the files.
    // isBusy(realPath) says whether an upload is writing to that hidden temporary file right now.
    async moveItem(shareId, rel, toShareId, toFolderRel, newName, view, canChange, { isBusy, copied, removed } = {}) {
      const it = await this._item(shareId, rel, view);
      checkChange(it.share, it.rel);
      const files = it.isDir ? await this._filesUnder(it.root, it.real) : [];
      this._mayChange(it, files, canChange);
      if (it.isDir) await this._notBusy(it.real, isBusy);
      const name = typeof newName === 'string' && newName.trim() ? newName.trim() : path.basename(it.real);
      if (/[\\/]/.test(name) || name === '.' || name === '..' || isHidden(name)) throw new FileError(400, 'INVALID', 'Give it a name.');
      const toShare = shareOrThrow(toShareId || shareId);
      const parentRel = it.rel.includes('/') ? it.rel.slice(0, it.rel.lastIndexOf('/')) : '';
      const dest = await folderPath(toShare, toShare.id, toFolderRel === undefined || toFolderRel === null ? (toShare.id === shareId ? parentRel : '') : toFolderRel, view);
      checkInto(toShare, joinRel(dest.rel, name));
      if (!safePath(toShare.id, joinRel(dest.rel, name))) throw new FileError(400, 'INVALID', 'Windows can’t store that name.');
      if (it.isDir && (dest.dir === it.real || dest.dir.startsWith(it.real + path.sep))) throw new FileError(400, 'INVALID', 'A folder can’t go inside itself.');
      const oldName = path.basename(it.real);
      const movedFor = toRel => it.isDir ? files.map(f => ({ from: f, to: toRel + f.slice(it.rel.length) })) : [{ from: it.rel, to: toRel }];
      if (path.dirname(it.real) === dest.dir && name === oldName) return { share: toShare.id, path: it.rel, moved: [] };
      // Only the capital letters change ("goa.JPG" → "goa.jpg"): Windows sees the same name, so rename in place.
      if (path.dirname(it.real) === dest.dir && name.toLowerCase() === oldName.toLowerCase()) {
        const other = await fs.promises.lstat(path.join(dest.dir, name)).catch(() => null);
        const self = await fs.promises.lstat(it.real);
        if (other && other.ino === self.ino && other.dev === self.dev) {
          try { await fs.promises.rename(it.real, path.join(dest.dir, name)); } catch (e) { throw moveError(e); }
          const toRel = joinRel(dest.rel, name);
          this.forget(shareId);
          return { share: toShare.id, path: toRel, isDir: it.isDir, moved: movedFor(toRel) };
        }
      }
      let toRel = null;
      const placed = await this._placeAt(it.real, dest.dir, name, it.isDir, {
        placed: async n => { toRel = joinRel(dest.rel, n); if (copied) await copied(movedFor(toRel)); },
        removed: async () => {
          const was = it.isDir ? files : [it.rel];
          const gone = [];
          for (const f of was) if (!(await fs.promises.lstat(path.join(it.root, ...f.split('/'))).then(() => true, () => false))) gone.push(f);
          if (removed) await removed(gone);
        }
      }).finally(() => { this.forget(shareId); this.forget(toShare.id); });
      toRel = joinRel(dest.rel, placed.name);
      return { share: toShare.id, path: toRel, isDir: it.isDir, moved: placed.across ? [] : movedFor(toRel), across: placed.across };
    },
    // A folder with an upload being written into it (a hidden temporary file in it or below) can't move.
    async _notBusy(real, isBusy) {
      if (!isBusy) return;
      const stack = [real];
      while (stack.length) {
        const dir = stack.pop();
        for (const d of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
          const p = path.join(dir, d.name);
          if (isTemp(d.name) && await isBusy(p)) throw new FileError(409, 'BUSY', 'A file is still uploading into this folder. Try again when it has finished.');
          if (d.isDirectory() && !d.isSymbolicLink()) stack.push(p);
        }
      }
    },

    // "Delete": the item goes to the share's hidden trash, under today's date and its old place, and is
    // removed for good after TRASH_DAYS (purgeTrash). Answers the files that went, for their records.
    async trashItem(shareId, rel, view, canChange, { isBusy } = {}) {
      const it = await this._item(shareId, rel, view);
      checkChange(it.share, it.rel);
      const files = it.isDir ? await this._filesUnder(it.root, it.real) : [it.rel];
      this._mayChange(it, files, canChange);
      if (it.isDir) await this._notBusy(it.real, isBusy);
      const day = new Date().toISOString().slice(0, 10);
      const parentRel = it.rel.includes('/') ? it.rel.slice(0, it.rel.lastIndexOf('/')) : '';
      const destDir = path.join(it.root, TRASH, day, ...(parentRel ? parentRel.split('/') : []));
      await fs.promises.mkdir(destDir, { recursive: true });
      await this._placeAt(it.real, destDir, path.basename(it.real), it.isDir);
      this.forget(shareId);
      return { trashed: files };
    },

    // Empties trash older than TRASH_DAYS in every share. Answers how many dated folders went.
    async purgeTrash(now = Date.now(), days = TRASH_DAYS) {
      let gone = 0;
      for (const share of shares) {
        let root;
        try { root = await fs.promises.realpath(share.rootPath); } catch (e) { continue; }
        const trash = path.join(root, TRASH);
        for (const d of await fs.promises.readdir(trash, { withFileTypes: true }).catch(() => [])) {
          const at = Date.parse(d.name);
          if (!d.isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(d.name) || !(at < now - days * 864e5)) continue;
          await fs.promises.rm(path.join(trash, d.name), { recursive: true, force: true }).then(() => gone++, () => {});
        }
      }
      return gone;
    },

    // Size of each file that still exists, for revoke and restore figures. Missing ones are skipped.
    async sizes(keys) {
      let count = 0, bytes = 0;
      await Promise.all(keys.map(async k => {
        const p = byId.has(k.share) && safePath(k.share, k.rel);
        if (!p) return;
        try { const st = await fs.promises.stat(p); if (st.isFile()) { count++; bytes += st.size; } } catch (e) { /* gone from disk */ }
      }));
      return { count, bytes };
    },

    // An open, verified file the caller may see, and its size. The caller streams it and closes it.
    // Another account's file is "not found", the same answer as a file that doesn't exist.
    async openFile(shareId, rel, view) {
      const share = shareOrThrow(shareId);
      const target = safePath(shareId, rel);
      if (!target || target === safePath(shareId, '')) throw NOT_FOUND('file');
      const root = await realRoot(share);
      try {
        const real = await confirmInside(root, target);
        const canon = canonical(root, real);
        if (canon.split('/').some(isHidden) || !view.fileVisible(shareId, canon)) throw NOT_FOUND('file');
        checkSeen(share, canon, 'file');
        const handle = await fs.promises.open(real, 'r');
        const st = await handle.stat();
        if (!st.isFile()) { await handle.close(); throw NOT_FOUND('file'); }
        return { handle, size: st.size, mtime: st.mtime, name: path.basename(real) };
      } catch (e) {
        if (e instanceof FileError) throw e;
        if (e.code === 'EPERM' || e.code === 'EACCES' || e.code === 'EBUSY') throw new FileError(423, 'LOCKED', 'Windows won’t let Attic read this file. It may be open in another program.');
        throw NOT_FOUND('file');
      }
    }
  };
}

// One "bytes=a-b" range, or null for the whole file; throws on a range that can't be satisfied.
function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null; // multi-range or junk: send the whole file
  let start, end;
  if (m[1] === '') { start = Math.max(0, size - Number(m[2])); end = size - 1; } // last N bytes
  else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (start > end || start >= size) throw new FileError(416, 'RANGE', 'Requested range not satisfiable.');
  return { start, end };
}

module.exports = { createFiles, parseRange, fileId, FileError, INLINE };

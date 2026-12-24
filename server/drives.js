// drives.js — 0.15 (AT-3): whole drives in Attic, for the master account only.
//
// One switch in Settings adds every drive letter on the HP (C: to Z:, including a USB drive while it's
// plugged in) next to the shares. Nobody else ever sees them (ownership.js, masterOnly). A share that's a
// folder on one of the drives stays a share: paths into it through the drive are read as paths in the share
// (files.js, locate), so its files keep their owners and are never listed twice.
//
// ATTIC_DRIVES (tests only): { "T": "<folder standing in for T:\>" }.
'use strict';
const fs = require('fs');

const LETTERS = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split(''); // not A: and B:, the old floppy letters
const idOf = letter => 'drive_' + letter.toLowerCase(); // "_" never appears in a share's id made from its name

// A drive that doesn't answer (a network drive that's gone, an empty card reader) is left out.
const answers = root => Promise.race([
  fs.promises.stat(root).then(st => st.isDirectory(), () => false),
  new Promise(r => setTimeout(r, 2500, false).unref())
]);

async function findDrives() {
  const fake = process.env.ATTIC_DRIVES ? JSON.parse(process.env.ATTIC_DRIVES) : null;
  const all = fake ? Object.entries(fake) : LETTERS.map(l => [l, l + ':\\']);
  const up = await Promise.all(all.map(([, root]) => answers(root)));
  return all.filter((_, i) => up[i]).map(([l, rootPath]) => ({ id: idOf(l), name: l + ':', rootPath, deviceType: 'hdd', wholeDrive: true }));
}

// Windows' own folders at the top of a drive. They can be looked at, never changed from Attic, and they're
// left out of Photos, Videos, Other and the counts. Users\<name> and its AppData can't be moved or deleted.
const SYSTEM = new Set(['windows', 'windows.old', 'program files', 'program files (x86)', 'programdata', 'recovery', 'boot', 'efi', 'perflogs', 'msocache',
  'config.msi', '$winreagent', '$windows.~bt', '$windows.~ws', 'documents and settings', 'pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'bootmgr', 'dumpstack.log.tmp']);
const HIDDEN = new Set(['$recycle.bin', 'system volume information']);
const segs = rel => rel.toLowerCase().split('/');
const isDriveHidden = rel => HIDDEN.has(segs(rel)[0]);
const inSystem = rel => SYSTEM.has(segs(rel)[0]);
function isFixed(rel) {
  const s = segs(rel);
  return inSystem(rel) || (s[0] === 'users' && (s.length <= 2 || s[2] === 'appdata'));
}
// Skipped when a whole drive is read for the index: programs' own files, not the person's.
const SKIP = new Set(['appdata', 'node_modules', '.git', '.cache']);
const skipInIndex = (rel, name) => inSystem(rel) || isDriveHidden(rel) || SKIP.has(name.toLowerCase());
// And only kinds of file a person keeps (the interface's own list, ui/js/util.js, by category).
const KEPT = /\.(jpe?g|png|gif|webp|bmp|avif|hei[cf]|tiff?|raw|cr2|cr3|nef|arw|dng|mp4|m4v|mkv|mov|avi|webm|wmv|flv|mpe?g|3gp|mp3|m4a|aac|wav|ogg|flac|wma|opus|pdf|docx?|xlsx?|pptx?|odt|ods|odp|txt|md|rtf|csv|epub|mobi|zip|rar|7z|tar|gz|iso)$/i;

module.exports = { findDrives, isDriveHidden, inSystem, isFixed, skipInIndex, KEPT };

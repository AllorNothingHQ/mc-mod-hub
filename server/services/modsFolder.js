const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { downloadToDir } = require('./safeDownload');

// Mounted as a Docker volume — see the "Data"-style Path config in the
// Unraid template. Left unmounted by default; enable_mods_folder gates the
// whole feature so nothing tries to touch a folder that isn't there.
const MODS_DIR = process.env.MODS_DIR || '/mods';

async function isAvailable() {
  try {
    await fsp.access(MODS_DIR, fs.constants.R_OK | fs.constants.W_OK);
    return true;
  } catch (e) {
    return false;
  }
}

async function listJarFiles() {
  const entries = await fsp.readdir(MODS_DIR, { withFileTypes: true });
  return entries
    .filter(e => e.isFile() && e.name.toLowerCase().endsWith('.jar'))
    .map(e => e.name);
}

async function readFile(filename) {
  const safeName = path.basename(filename);
  return fsp.readFile(path.join(MODS_DIR, safeName));
}

// Only ever writes a plain .jar basename inside MODS_DIR. The URL is checked (known mod hosts,
// public addresses only, size cap) and the file is validated as a zip before it is renamed into place.
// A file that already has this name is an error (code EEXIST) unless replace is set; then it is kept first
// (see keepOld). Returns the saved name and the kept copy's name, or null when nothing was replaced.
async function downloadTo(filename, url, { replace = false } = {}) {
  let kept = null;
  const saved = await downloadToDir(MODS_DIR, filename, url, async (name) => {
    if (!(await exists(name))) return;
    if (!replace) throw Object.assign(new Error(`${name} is already in the mods folder`), { code: 'EEXIST' });
    kept = await keepOld(name);
  });
  return { saved, kept };
}

async function exists(filename) {
  return fsp.lstat(path.join(MODS_DIR, path.basename(filename))).then(() => true, (e) => {
    if (e.code === 'ENOENT') return false;
    throw e;
  });
}

// Copies a jar to "<name>.jar.old" (then .old2, .old3...) in the same folder. Mod loaders read only files that
// end in .jar, so the copy is inactive; rename it back to undo an update. Never replaces an earlier copy.
async function keepOld(filename) {
  const name = path.basename(filename);
  for (let n = 1; ; n++) {
    const copy = `${name}.old${n === 1 ? '' : n}`;
    try {
      await fsp.copyFile(path.join(MODS_DIR, name), path.join(MODS_DIR, copy), fs.constants.COPYFILE_EXCL);
      return copy;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
}

// Takes a jar out of use: keeps a copy, then removes the original.
async function retire(filename) {
  const copy = await keepOld(filename);
  await fsp.unlink(path.join(MODS_DIR, path.basename(filename)));
  return copy;
}

module.exports = { MODS_DIR, isAvailable, listJarFiles, readFile, downloadTo, exists, retire };

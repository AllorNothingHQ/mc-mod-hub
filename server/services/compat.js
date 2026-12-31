// Decides which newer file may replace an installed one. The app does not know which loader and Minecraft
// version the server runs, only what the installed file is made for. So an update must list every loader and
// every Minecraft version the installed file lists: then it runs wherever the installed file runs.
//
// Files are described as { version, published, loaders, gameVersions } (published: ISO date).

const covers = (installed, candidate) => installed.every(v => candidate.includes(v));

function fits(installed, file) {
  if (!installed.gameVersions.length || !covers(installed.gameVersions, file.gameVersions)) return false;
  // No loader listed: only safe when the new file lists none either (Bukkit plugins on CurseForge).
  return installed.loaders.length ? covers(installed.loaders, file.loaders) : !file.loaders.length;
}

/**
 * update: the newest file that is newer than the installed one and fits it, or null.
 * newestOther: the newest file made for something else, when it is newer than both, or null.
 */
function pickUpdate(installed, files) {
  const time = f => Date.parse(f.published);
  const newer = files.filter(f => time(f) > time(installed)).sort((a, b) => time(b) - time(a));
  const update = newer.find(f => fits(installed, f)) || null;
  const other = newer[0] && newer[0] !== update ? newer[0] : null;
  return {
    update,
    newestOther: other && { version: other.version, loaders: other.loaders, gameVersions: other.gameVersions }
  };
}

// Newest first. Releases (1.21.1, 26.1) come before snapshots (24w14a).
function compareGameVersions(a, b) {
  const isRelease = v => /^\d+(\.\d+)+$/.test(v);
  return isRelease(b) - isRelease(a) || b.localeCompare(a, 'en', { numeric: true });
}

/** What the files are made for: [{ loader, gameVersions }], the loader of the newest file first. */
function listChoices(files) {
  const byLoader = new Map();
  for (const f of files) {
    for (const loader of f.loaders) {
      if (!byLoader.has(loader)) byLoader.set(loader, new Set());
      f.gameVersions.forEach(v => byLoader.get(loader).add(v));
    }
  }
  return [...byLoader].map(([loader, versions]) => ({ loader, gameVersions: [...versions].sort(compareGameVersions) }));
}

module.exports = { pickUpdate, listChoices };

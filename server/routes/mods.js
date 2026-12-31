const express = require('express');
const path = require('path');
const router = express.Router();
const { getSetting } = require('../db');
const { wrap } = require('../asyncRoute');
const { requireAuth } = require('./admin');
const modsFolder = require('../services/modsFolder');
const modrinth = require('../services/modrinth');
const curseforge = require('../services/curseforge');
const hangar = require('../services/hangar');
const github = require('../services/github');
const spigot = require('../services/spigot');
const installs = require('../services/installs');
const { pickUpdate, listChoices } = require('../services/compat');
const { sha1Hex, curseforgeFingerprint } = require('../services/hashing');
const { safeJarName } = require('../services/safeDownload');

// Sources with no public hash-lookup API — anything installed from these
// through this app gets a provenance row (see installs.js) so the update
// tracker has something to follow up on later. Modrinth/CurseForge don't
// need this at all; exact content hashing already identifies those
// regardless of install path.
const PROVENANCE_SOURCES = ['hangar', 'spigot', 'github'];

function featureEnabled() {
  return getSetting('enable_mods_folder') === '1';
}

// Follows up on a provenance row for a file that didn't hash-match Modrinth
// or CurseForge. None of Hangar, SpigotMC, or GitHub publish a hash-lookup
// API, so this is "ask the source what it says is newest right now" rather
// than exact content identification — still meaningfully better than
// leaving every plugin installed from these sources permanently
// "unmatched" in My Mods, but returns null (not a guess) if the source
// can't be reached or the recorded provenance doesn't resolve to anything
// anymore (e.g. a Hangar project that's since been deleted).
async function lookupProvenance(row, githubToken) {
  const { source, slug, installed_version: installedVersion } = row;
  try {
    if (source === 'hangar') {
      const [owner, projectSlug] = slug.split('/');
      const latest = await hangar.getLatestDownload(owner, projectSlug);
      if (!latest) return null;
      return {
        title: projectSlug,
        icon: null,
        pageUrl: `https://hangar.papermc.io/${owner}/${projectSlug}`,
        installedVersion,
        latestVersion: latest.version,
        upToDate: installedVersion != null ? latest.version === installedVersion : null,
        updateDownloadUrl: installedVersion !== latest.version ? latest.url : null,
        updateFilename: latest.filename,
        updateVersion: latest.version,
        slug
      };
    }
    if (source === 'github') {
      const [owner, repo] = slug.split('/');
      const latest = await github.getLatestJarAsset(owner, repo, githubToken);
      if (!latest) return null;
      return {
        title: repo,
        icon: null,
        pageUrl: `https://github.com/${slug}`,
        installedVersion,
        latestVersion: latest.version,
        upToDate: installedVersion != null ? latest.version === installedVersion : null,
        updateDownloadUrl: installedVersion !== latest.version ? latest.url : null,
        updateFilename: latest.filename,
        updateVersion: latest.version,
        slug
      };
    }
    if (source === 'spigot') {
      const [latest, info] = await Promise.all([
        spigot.getLatestVersion(slug),
        spigot.getResourceInfo(slug)
      ]);
      if (!latest) return null;
      const latestId = String(latest.id);
      return {
        title: (info && info.name) || `Resource ${slug}`,
        icon: `https://api.spiget.org/v2/resources/${slug}/icon`,
        pageUrl: `https://www.spigotmc.org/resources/${slug}/`,
        installedVersion: installedVersion || null,
        latestVersion: latest.name,
        upToDate: installedVersion != null ? latestId === installedVersion : null,
        // Spiget's download endpoint always serves whatever is currently
        // latest, so there's no separate "old vs new" URL — same one either way.
        updateDownloadUrl: installedVersion !== latestId ? `https://api.spiget.org/v2/resources/${slug}/download` : null,
        updateFilename: row.filename,
        updateVersion: latestId,
        slug
      };
    }
  } catch (e) {
    return null;
  }
  return null;
}

function askToReplace(res, filename) {
  return res.status(409).json({ error: `${filename} is already in the mods folder`, exists: true, filename });
}

// Public capability check so the search page knows whether to show
// "Install to my server" buttons at all — no filesystem or auth info leaks
// through this, just two booleans.
router.get('/mods/status', wrap(async (req, res) => {
  const enabled = featureEnabled();
  const available = enabled ? await modsFolder.isAvailable() : false;
  res.json({ enabled, available, dir: modsFolder.MODS_DIR });
}));

// Scans every .jar in the mounted mods folder, identifies it by exact
// content hash against Modrinth (SHA1) and CurseForge (murmur2 fingerprint),
// and reports whether a newer version is available for anything matched. Only a
// file for the same loader and Minecraft versions counts (see compat.js).
// Unmatched files are still listed (so the folder's contents are visible)
// but with no update information — there's nothing to compare against.
router.get('/mods/installed', requireAuth, wrap(async (req, res) => {
  if (!featureEnabled()) return res.status(400).json({ error: 'Mods folder feature is disabled in admin config' });
  if (!(await modsFolder.isAvailable())) {
    return res.status(400).json({ error: `Mods folder (${modsFolder.MODS_DIR}) is not mounted or not writable` });
  }

  const filenames = await modsFolder.listJarFiles();
  const sha1ByFile = {};
  const fingerprintByFile = {};

  for (const name of filenames) {
    try {
      const buf = await modsFolder.readFile(name);
      sha1ByFile[name] = sha1Hex(buf);
      fingerprintByFile[name] = curseforgeFingerprint(buf);
    } catch (e) {
      // Unreadable file (permissions, mid-write, etc.) — skip it rather than fail the whole scan.
    }
  }

  const errors = [];
  let modrinthMatches = {};
  let cfMatches = {};

  if (getSetting('enable_modrinth') === '1') {
    try {
      modrinthMatches = await modrinth.lookupByHashes(Object.values(sha1ByFile));
    } catch (e) {
      errors.push({ source: 'modrinth', message: e.message });
    }
  }
  if (getSetting('enable_curseforge') === '1' && getSetting('curseforge_api_key')) {
    try {
      cfMatches = await curseforge.lookupByFingerprints(Object.values(fingerprintByFile), getSetting('curseforge_api_key'));
    } catch (e) {
      errors.push({ source: 'curseforge', message: e.message });
    }
  }

  // Batch-fetch Modrinth project metadata (title/icon) for every match in one call.
  const modrinthProjectIds = [...new Set(
    Object.values(modrinthMatches).map(m => m.project_id).filter(Boolean)
  )];
  let modrinthProjects = {};
  if (modrinthProjectIds.length) {
    try {
      const projects = await modrinth.getProjectsByIds(modrinthProjectIds);
      modrinthProjects = Object.fromEntries(projects.map(p => [p.id, p]));
    } catch (e) {
      errors.push({ source: 'modrinth', message: `Project lookup: ${e.message}` });
    }
  }

  const items = [];
  for (const name of filenames) {
    const sha1 = sha1ByFile[name];
    const fingerprint = fingerprintByFile[name];
    const mrMatch = sha1 ? modrinthMatches[sha1] : undefined;
    const cfMatch = fingerprint !== undefined ? cfMatches[fingerprint] : undefined;

    if (mrMatch) {
      const project = modrinthProjects[mrMatch.project_id];
      let versions = null;
      try {
        versions = await modrinth.getVersions(mrMatch.project_id);
      } catch (e) { /* leave versions null — still show the match, just without an update verdict */ }
      // A version can hold more files than its main one, such as one per
      // loader. Which file of the next version belongs to such a file is unknown.
      const mainFile = modrinth.primaryFile(mrMatch);
      const isMainFile = !!mainFile && (mrMatch.files.length === 1 || (mainFile.hashes || {}).sha1 === sha1);
      const known = !!versions && isMainFile;
      const { update, newestOther } = known
        ? pickUpdate(modrinth.describeVersion(mrMatch), versions.map(modrinth.describeVersion))
        : { update: null, newestOther: null };
      items.push({
        filename: name,
        matched: true,
        source: 'modrinth',
        title: (project && project.title) || mrMatch.name,
        icon: project && project.icon_url,
        pageUrl: project ? `https://modrinth.com/${project.project_type || 'mod'}/${project.slug}` : null,
        installedVersion: mrMatch.version_number,
        latestVersion: known ? (update ? update.version : mrMatch.version_number) : null,
        upToDate: known ? !update : null,
        updateDownloadUrl: update && update.file ? update.file.url : null,
        updateFilename: update && update.file ? update.file.filename : null,
        newestOther
      });
    } else if (cfMatch) {
      const mod = cfMatch.mod;
      const installedFile = cfMatch.file;
      const latestFiles = cfMatch.latestFiles || [];
      const { update, newestOther } = pickUpdate(curseforge.describeFile(installedFile), latestFiles.map(curseforge.describeFile));
      // CurseForge sends only some of a project's files here. "Up to date" is
      // certain only when the installed file is one of them.
      const isListed = latestFiles.some(f => f.id === installedFile.id);
      const installedVersion = installedFile.displayName || installedFile.fileName;
      items.push({
        filename: name,
        matched: true,
        source: 'curseforge',
        title: mod && mod.name,
        icon: mod && mod.logo && mod.logo.thumbnailUrl,
        pageUrl: mod && mod.links && mod.links.websiteUrl,
        installedVersion,
        latestVersion: update ? update.version : (isListed ? installedVersion : null),
        upToDate: update ? false : (isListed ? true : null),
        updateDownloadUrl: update ? update.file.downloadUrl : null,
        updateFilename: update ? update.file.fileName : null,
        newestOther
      });
    } else {
      const provenanceRow = installs.get(name);
      const provenance = provenanceRow ? await lookupProvenance(provenanceRow, getSetting('github_token')) : null;
      if (provenance) {
        items.push({ filename: name, matched: true, source: provenanceRow.source, ...provenance });
      } else {
        items.push({
          filename: name,
          matched: false,
          source: null,
          title: null,
          installedVersion: null,
          latestVersion: null,
          upToDate: null
        });
      }
    }
  }

  res.json({ items, errors });
}));

// Modrinth, Hangar, and GitHub search results don't carry a direct file URL
// (their search APIs don't expose one), so for those sources this resolves
// the latest file itself from the project slug/owner-repo rather than
// requiring the frontend to know each site's download URL scheme.
// CurseForge and Spigot results already carry downloadUrl/downloadFilename
// directly from search, so those are used as-is.
//
// Two answers with status 409 ask the page a question first:
//   choices: a Modrinth project has files for several loaders or Minecraft
//            versions. Send the request again with loader and gameVersion.
//   exists:  a jar with this name is in the folder. Send the request again with
//            replace: true; the present jar is kept as "<name>.jar.old".
router.post('/mods/install', requireAuth, wrap(async (req, res) => {
  if (!featureEnabled()) return res.status(400).json({ error: 'Mods folder feature is disabled in admin config' });
  if (!(await modsFolder.isAvailable())) {
    return res.status(400).json({ error: `Mods folder (${modsFolder.MODS_DIR}) is not mounted or not writable` });
  }
  const { source, slug, downloadUrl, filename, loader, gameVersion, replace } = req.body || {};

  let name = filename;
  try {
    let url = downloadUrl;
    let installedVersion = null;
    if (source === 'modrinth') {
      if (!slug) return res.status(400).json({ error: 'slug is required for Modrinth installs' });
      const versions = (await modrinth.getVersions(slug) || [])
        .map(modrinth.describeVersion)
        .filter(v => v.file && v.file.filename.toLowerCase().endsWith('.jar'))
        .sort((a, b) => Date.parse(b.published) - Date.parse(a.published));
      if (!versions.length) return res.status(404).json({ error: 'No downloadable .jar file found for this project' });
      const choices = listChoices(versions);
      const isOneChoice = choices.length < 2 && (!choices.length || choices[0].gameVersions.length < 2);
      if (!isOneChoice && (!loader || !gameVersion)) {
        return res.status(409).json({ error: 'Choose the mod loader and Minecraft version of your server', choices });
      }
      const chosen = isOneChoice ? versions[0] : versions.find(v => v.loaders.includes(loader) && v.gameVersions.includes(gameVersion));
      if (!chosen) return res.status(404).json({ error: 'No file found for this loader and Minecraft version' });
      url = chosen.file.url;
      name = chosen.file.filename;
    } else if (source === 'hangar') {
      if (!slug || !slug.includes('/')) return res.status(400).json({ error: 'slug (owner/slug) is required for Hangar installs' });
      const [owner, projectSlug] = slug.split('/');
      const file = await hangar.getLatestDownload(owner, projectSlug);
      if (!file) return res.status(404).json({ error: 'No downloadable file found for this project' });
      url = file.url;
      name = file.filename;
      installedVersion = file.version;
    } else if (source === 'github') {
      if (!slug || !slug.includes('/')) return res.status(400).json({ error: 'slug (owner/repo) is required for GitHub installs' });
      const [owner, repo] = slug.split('/');
      const file = await github.getLatestJarAsset(owner, repo, getSetting('github_token'));
      if (!file) return res.status(404).json({ error: 'No .jar release asset found for this repository' });
      url = file.url;
      name = file.filename;
      installedVersion = file.version;
    } else if (source === 'spigot' && slug) {
      // Spigot's downloadUrl/filename already come from the frontend
      // (search results carry a static per-resource URL) — this just also
      // grabs the current version id so the update tracker has a baseline
      // to compare a future check against.
      const latest = await spigot.getLatestVersion(slug);
      if (latest) installedVersion = String(latest.id);
    }
    if (!url || !name) return res.status(400).json({ error: 'downloadUrl and filename are required' });
    name = safeJarName(name);
    if (replace !== true && await modsFolder.exists(name)) return askToReplace(res, name);
    const { saved, kept } = await modsFolder.downloadTo(name, url, { replace: replace === true });
    if (PROVENANCE_SOURCES.includes(source) && slug) {
      installs.record(saved, source, slug, installedVersion);
    }
    res.json({ ok: true, filename: saved, kept: kept ? [kept] : [] });
  } catch (e) {
    // The file appeared while the download ran.
    if (e.code === 'EEXIST') return askToReplace(res, name);
    res.status(400).json({ error: e.message });
  }
}));

// Replaces an installed file with a newer version. If the new file has a
// different filename than the old one (common — CurseForge/Modrinth file
// names usually embed the version), the old file is taken out of use so you
// don't end up with both versions active at once. The old file is always kept
// as "<name>.jar.old".
router.post('/mods/update', requireAuth, wrap(async (req, res) => {
  if (!featureEnabled()) return res.status(400).json({ error: 'Mods folder feature is disabled in admin config' });
  if (!(await modsFolder.isAvailable())) {
    return res.status(400).json({ error: `Mods folder (${modsFolder.MODS_DIR}) is not mounted or not writable` });
  }
  const { downloadUrl, newFilename, newVersion } = req.body || {};
  const oldFilename = path.basename(String((req.body || {}).oldFilename || ''));
  if (!oldFilename || !downloadUrl || !newFilename) {
    return res.status(400).json({ error: 'oldFilename, downloadUrl, and newFilename are required' });
  }
  try {
    // The file being replaced must be a jar that is really in the mods folder.
    if (!(await modsFolder.listJarFiles()).includes(oldFilename)) {
      return res.status(400).json({ error: 'oldFilename is not a .jar in the mods folder' });
    }
    // Carry the provenance row forward *before* the old file is retired —
    // for Hangar/Spigot/GitHub matches this is what keeps My Mods able to
    // recognize the file again on the next scan instead of it silently
    // reverting to "unmatched" the moment it gets renamed.
    const provenanceRow = installs.get(oldFilename);
    const { saved, kept } = await modsFolder.downloadTo(newFilename, downloadUrl, { replace: true });
    const keptFiles = kept ? [kept] : [];
    if (saved !== oldFilename) keptFiles.push(await modsFolder.retire(oldFilename));
    if (provenanceRow) {
      installs.rename(oldFilename, saved, provenanceRow.source, provenanceRow.slug, newVersion || null);
    }
    res.json({ ok: true, filename: saved, kept: keptFiles });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}));

module.exports = router;

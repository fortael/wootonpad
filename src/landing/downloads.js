// Where the download buttons lead: straight to the file of the newest release
// that has one. Asked of GitHub when the page opens, so a release needs nothing
// changed here. Each file is looked for on its own — a release is published
// before its builds are done, and until then the one before it is offered.

const REPO = 'dabbleton/wootonpad';
export const LATEST_RELEASE = `https://github.com/${REPO}/releases/latest`;
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases?per_page=10`;

/** By file name, as electron-builder gives them; x64 is the one not named. */
const FILES = {
  mac: name => /\.dmg$/i.test(name),
  windows: name => /\.exe$/i.test(name),
  appImage: name => /\.AppImage$/i.test(name) && !/arm64/i.test(name),
  appImageArm: name => /arm64\.AppImage$/i.test(name),
  deb: name => /\.deb$/i.test(name) && !/arm64/i.test(name),
  debArm: name => /arm64\.deb$/i.test(name),
};

/**
 * @param {any} releases  GitHub's list, newest first
 * @returns {Record<keyof typeof FILES, { url: string, version: string } | null>}
 */
export function latestFiles(releases) {
  const ready = (Array.isArray(releases) ? releases : []).filter(r => r && !r.draft && !r.prerelease);
  const find = (fits) => {
    for (const release of ready) {
      const file = (release.assets || []).find(a => fits(a.name) && (a.state || 'uploaded') === 'uploaded');
      if (file) return { url: file.browser_download_url, version: String(release.tag_name).replace(/^v/, '') };
    }
    return null;
  };
  return /** @type {any} */ (Object.fromEntries(Object.entries(FILES).map(([id, fits]) => [id, find(fits)])));
}

/** Nothing found, or GitHub not answering: the buttons lead to the release page. */
export async function loadLatestFiles() {
  try {
    const res = await fetch(RELEASES_API);
    return latestFiles(res.ok ? await res.json() : []);
  } catch { return latestFiles([]); }
}

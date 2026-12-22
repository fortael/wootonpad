const test = require('node:test');
const assert = require('node:assert/strict');

const release = (version, names, more = {}) => ({
  tag_name: `v${version}`, draft: false, prerelease: false,
  assets: names.map(name => ({ name, state: 'uploaded', browser_download_url: `https://x.example/${version}/${name}` })),
  ...more,
});
const all = v => [
  `WootonPad-${v}-arm64.dmg`, 'latest-mac.yml', `WootonPad.Setup.${v}.exe`, `WootonPad-${v}.AppImage`,
  `WootonPad-${v}-arm64.AppImage`, `wootonpad_${v}_amd64.deb`, `wootonpad_${v}_arm64.deb`,
];

test('each button gets its own file of the newest release', async () => {
  const { latestFiles } = await import('../src/landing/downloads.js');
  const files = latestFiles([release('2.0.0', all('2.0.0')), release('1.0.0', all('1.0.0'))]);
  assert.deepEqual(Object.fromEntries(Object.entries(files).map(([k, f]) => [k, f.url.split('/').pop()])), {
    mac: 'WootonPad-2.0.0-arm64.dmg',
    windows: 'WootonPad.Setup.2.0.0.exe',
    appImage: 'WootonPad-2.0.0.AppImage',
    appImageArm: 'WootonPad-2.0.0-arm64.AppImage',
    deb: 'wootonpad_2.0.0_amd64.deb',
    debArm: 'wootonpad_2.0.0_arm64.deb',
  });
});

test('a file still being built is taken from the release before', async () => {
  const { latestFiles } = await import('../src/landing/downloads.js');
  const uploading = release('2.0.0', ['WootonPad-2.0.0-arm64.dmg', 'WootonPad.Setup.2.0.0.exe']);
  uploading.assets[0].state = 'starter';
  const files = latestFiles([
    release('3.0.0', all('3.0.0'), { draft: true }), release('3.0.0-beta', all('3.0.0-beta'), { prerelease: true }),
    uploading, release('1.0.0', ['WootonPad-1.0.0-arm64.dmg']),
  ]);
  assert.equal(files.mac.version, '1.0.0');
  assert.equal(files.windows.version, '2.0.0');
  assert.equal(files.appImage, null);
});

test('an answer that is not a list finds nothing', async () => {
  const { latestFiles } = await import('../src/landing/downloads.js');
  assert.equal(latestFiles({ message: 'rate limit' }).mac, null);
});

import process from 'node:process';
// A PS5 on 14.23: the case the update rules are made for. Shapes follow the native API.
export const FIRMWARE = '14.23';
// The mock server's own copy of the catalog; installed items carry the same address.
export const CATALOG = `http://localhost:${process.env.MOCK_PORT || 8081}/test_repo.json`;

const repoItem = (id, name, version, author, filename = `${name}_${version}.elf`) => ({
  slot: `repo/${id}@46730479`, path: `/data/pldmgr/payloads/repo/${id}@46730479/${filename}`, kind: 'repo', filename,
  id, source_url: CATALOG, source_name: 'Official Repository', name, version, checksum: 'e6c1babbfd5e1b766d12b659853b514b9faedf6333cbe8cb514b1a3e79b7ce39',
  last_update: '2026-12-23', author, details_url: '', source: '', description: '',
});
const localItem = (folder, filename, version) => ({
  slot: `local/${folder}`, path: `/data/pldmgr/payloads/local/${folder}/${filename}`, kind: 'local', filename, origin: 'upload', origin_detail: '', version,
});

export const items = [
  localItem('kstuff-14.23', 'kstuff.elf', 'v0.1.2'),
  repoItem('nanodns', 'nanoDNS', '0.4', 'drakmor'),
  repoItem('shadowmountplus', 'ShadowMountPlus', '1.7beta13', 'drakmor'),
  repoItem('ftpsrv-drakmor', 'ftpsrv-drakmor', '1.16-ng-stable', 'drakmor'),
  repoItem('websrv', 'websrv', 'v0.34', 'ps5-payload-dev'),
  repoItem('klogsrv', 'klogsrv', 'v0.9', 'ps5-payload-dev'),
  repoItem('garlic-savemgr', 'garlic-savemgr', 'v2.0.8', 'earthonion'),
  repoItem('etahen', 'etaHEN', '2.5B', 'etaHEN', 'etaHEN_2.5B.bin'),
  localItem('my-tool', 'my_tool.elf', ''),
];
export const usb = ['/mnt/usb0/linux_loader_v2.5.elf'];
export const autoloadList = [items[1].slot, '!2000', items[0].slot, '!3000', items[2].slot, items[3].slot];

export const processes = [
  { pid: 61, name: 'nanodns.elf', memory: 2.4, is_daemon: true },
  { pid: 74, name: 'shadowmountplus.elf', memory: 18.9, is_daemon: true },
  { pid: 82, name: 'ftpsrv-ps5.elf', memory: 4.1, is_daemon: true },
];

const row = (item, extra) => ({
  slot: item.slot, name: item.name || item.filename, kind: item.kind, installed: item.version, latest: '', source: '', upstream: '', pattern: '',
  state: 'current', message: '', autoload: autoloadList.includes(item.slot), policy: 'safe', policy_default: 'safe', policy_explicit: false,
  sensitive: false, pinned: false, prerelease: false, unverified: false, repo: '', asset: '', skip: '', has_previous: false, previous: '',
  fw_min: 0, fw_max: 0, fw: 'unknown', ...extra,
});

export const updates = {
  enabled: true, budget: 20, self_update: true, running: false, last_run: Math.floor(Date.now() / 1000) - 420, network: 'online', firmware: FIRMWARE,
  channel: { repo: 'coenflict/ps5-payload-manager-neo', official: false, running: '0.8.0', pending: '', latest: 'v0.8.0', state: 'current', message: 'Up to date' },
  items: [
    row(items[0], { name: 'kstuff', state: 'available', latest: 'v0.1.3', source: 'upstream', upstream: 'Fenix46/kstuff-ng-14.23', pattern: 'kstuff*.elf',
      repo: 'Fenix46/kstuff-ng-14.23', pinned: true, sensitive: true, policy: 'notify', policy_default: 'notify', fw_min: 1423, fw_max: 1423, fw: 'ok',
      message: 'Kernel payload; install it when you are ready to test it' }),
    row(items[1], { state: 'updated', installed: '0.4', has_previous: true, previous: '0.3', upstream: 'drakmor/nanoDNS', fw_min: 100, fw_max: 1442, fw: 'ok' }),
    row(items[2], { state: 'approval', latest: '1.7beta14a', source: 'upstream', upstream: 'drakmor/shadowMountPlus', pattern: 'ShadowMountPlus_*.zip', prerelease: true,
      policy_explicit: true, message: 'The firmware range of this release is not known; approve to install' }),
    row(items[3], { state: 'switch', latest: '1.16.1-ng', source: 'upstream', upstream: 'drakmor/ftpsrv', repo: 'drakmor/ftpsrv', pinned: true, fw_min: 1400, fw_max: 1423, fw: 'ok',
      message: 'The installed build came from another source' }),
    row(items[4], { upstream: 'ps5-payload-dev/websrv' }),
    row(items[5], { upstream: 'ps5-payload-dev/klogsrv', state: 'offline', message: 'GitHub could not be reached; keeping the installed version' }),
    row(items[6], { upstream: 'earthonion/garlic-savemgr', state: 'incompatible', latest: 'v2.1.0', source: 'catalog', fw_min: 100, fw_max: 1360, fw: 'incompatible',
      message: 'v2.1.0 is for firmware 1.00 to 13.60, this console runs 14.23' }),
    row(items[7], { upstream: 'etaHEN/etaHEN', pattern: 'etaHEN-*.bin', sensitive: true, policy: 'off', policy_default: 'notify', policy_explicit: true, state: 'disabled' }),
    row(items[8], { state: 'untracked', message: 'No update source; set an upstream repository to track it' }),
  ],
};

export const github = {
  'Fenix46/kstuff-ng-14.23': { version: 'v0.1.2', published: '2026-12-24', prerelease: false, fw_min: 1423, fw_max: 1423, fw: 'ok',
    assets: [{ name: 'kstuff.elf', size: 2071064, verified: true }] },
  'drakmor/shadowMountPlus': { version: '1.7beta14a', published: '2026-12-23', prerelease: true, fw_min: 0, fw_max: 0, fw: 'unknown',
    assets: [{ name: 'ShadowMountPlus_1.7beta14a.zip', size: 812345, verified: true }] },
  'EchoStretch/kstuff-ng': { version: 'v1.05', published: '2026-11-02', prerelease: false, fw_min: 100, fw_max: 1360, fw: 'incompatible',
    assets: [{ name: 'kstuff.elf', size: 1980000, verified: true }, { name: 'kstuff-debug.elf', size: 2480000, verified: false }] },
};

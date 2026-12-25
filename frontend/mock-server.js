import express from 'express';
import { mutationPolicy } from './mock-policy.js';
import { CATALOG, FIRMWARE, items, usb, autoloadList, processes, updates, github } from './mock-fixtures.js';
import fs from 'fs';
import path from 'path';

const app = express();
app.use(mutationPolicy);
app.use(express.json());
app.use(express.text({ type: 'text/plain', limit: '1mb' }));
app.use((req, res, next) => {
  if (typeof req.body === 'string') {
    try { req.body = JSON.parse(req.body); }
    catch { return res.status(400).json({ error: 'Invalid JSON' }); }
  }
  next();
});

// Public development fixture files are fetched as ordinary cross-origin GETs
// by the README view; this exception never authorizes API preflights/mutations.
const publicFixture = (req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*'); next();
};
// Serve the locally generated details/ README folder (repo root)
app.use('/details', publicFixture, express.static(path.resolve(process.cwd(), '..', 'details')));
app.use('/test_icons.json', publicFixture, express.static(path.resolve(process.cwd(), '..', 'test_icons.json')));
app.use('/test_repo.json', publicFixture, express.static(path.resolve(process.cwd(), '..', 'test_repo.json')));

// Log all requests to terminal
app.use((req, res, next) => {
  console.log(`[Mock] ${req.method} ${req.url}`);
  next();
});

const PORT = process.env.MOCK_PORT || 8081;

let logs = [
  "[PLDMGR] Mock Server initialized",
  "[PLDMGR] System ready",
  "[PLDMGR] Found 3 payloads on storage"
];

// Load the new-schema test repository (icons, author, release_notes, details_url)
let remoteRepository = [];
let remoteIcons = {};
try {
  const testRepo = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '..', 'test_repo.json'), 'utf8'));
  remoteRepository = testRepo.payloads || [];
  remoteIcons = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "..", "test_icons.json"), "utf8")).icons;
} catch {
  console.log('[Mock] Could not load ../test_repo.json — using built-in payloads');
  remoteRepository = [
    {
      name: "ftpsrv",
      filename: "ftpsrv_v0.19.elf",
      url: "https://itsplk.github.io/ps5_payloads/payloads/ftpsrv_v0.19.elf",
      description: "A simple FTP server that accepts connections on port 2121",
      version: "v0.19",
      checksum: "e6c1babbfd5e1b766d12b659853b514b9faedf6333cbe8cb514b1a3e79b7ce39"
    }
  ];
}

const communityRepository = [
  {
    name: "PS5 Hen Test",
    filename: "ps5_hen_test_v1.0.elf",
    url: "https://example.com/payloads/ps5_hen_test_v1.0.elf",
    description: "Community hen test payload — no checksum",
    version: "v1.0",
    author: "hen-community",
    release_notes: "## v1.0\n\n- No icon set — exercises the deterministic fake-icon fallback",
    details_url: "details/etahen.md"
  },
  {
    name: "Debug Tool",
    filename: "debug_tool_v2.1.elf",
    url: "https://example.com/payloads/debug_tool_v2.1.elf",
    description: "Debug utility from community repo",
    version: "v2.1",
    author: "ps5-payload-dev",
    release_notes: "## v2.1\n\n- Second community payload",
    details_url: "details/elfldr.md"
  }
];

const firmwareOf = p => /^kstuff(-ng)?$|^garlic-savemgr$/.test(p.name) ? { fw_min: 100, fw_max: 1360, fw: 'incompatible' }
  : /^(nanoDNS|ShadowMountPlus)$/.test(p.name) ? { fw_min: 100, fw_max: 1442, fw: 'ok' } : { fw_min: 0, fw_max: 0, fw: 'unknown' };

let lastRepositoryUpdate = Math.floor(Date.now() / 1000);

let mockSources = [
  { id: 'default', name: 'Official Repository', url: 'https://itsplk.github.io/ps5-payloads-mirror/payloads.json', removable: false },
  { id: 'source_community', name: 'Community Payloads', url: 'https://example.com/community-payloads.json', removable: true }
];

// MOCK_AUTOLOAD=1 starts with the autoload countdown instead of the app. Fields follow src/autoload.c.
const AUTOLOAD_IDLE = {
  state: 'disabled', remaining: -1, remaining_ms: -1000, delay: 10, total: 0, done: 0, successful: 0, failed: 0, skipped: 0,
  outcomes: '', current: '', list: '', entry_index: -1, entry_duration_ms: 0, entry_remaining_ms: 0, updating: false,
};
let autoloadStatus = { ...AUTOLOAD_IDLE };
let autoloadRun = 0;

async function runAutoload() {
  const run = ++autoloadRun, payloads = autoloadList.filter(token => token[0] !== '!');
  // Counts `field` down in small steps; false once the run was aborted.
  const pause = async (ms, field) => {
    for (let left = ms; left > 0 && run === autoloadRun; left -= 100) {
      if (field) autoloadStatus[field] = left;
      if (field === 'remaining_ms') autoloadStatus.remaining = Math.ceil(left / 1000);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (run === autoloadRun && field) autoloadStatus[field] = 0;
    return run === autoloadRun;
  };
  autoloadStatus = { ...AUTOLOAD_IDLE, state: 'countdown', total: payloads.length, outcomes: 'p'.repeat(payloads.length), list: autoloadList.join(',') };
  if (!await pause(autoloadStatus.delay * 1000, 'remaining_ms')) return;
  Object.assign(autoloadStatus, { state: 'executing', remaining: 0 });
  for (const [index, token] of autoloadList.entries()) {
    const delay = token[0] === '!' ? Number(token.slice(1)) : 0;
    Object.assign(autoloadStatus, { entry_index: index, current: delay ? 'DELAY' : token, entry_duration_ms: delay, entry_remaining_ms: delay });
    if (delay) { if (!await pause(delay, 'entry_remaining_ms')) return; continue; }
    // The first payload waits for the update check, like the boot gate does.
    autoloadStatus.updating = index === 0;
    if (index === 0 && !await pause(4000)) return;
    autoloadStatus.updating = false;
    logs.push(`[PLDMGR] Autoloading: ${token}`);
    if (!await pause(1500)) return;
    const done = ++autoloadStatus.done;
    autoloadStatus.successful++;
    autoloadStatus.outcomes = 's'.repeat(done) + 'p'.repeat(payloads.length - done);
  }
  Object.assign(autoloadStatus, { state: 'done', current: 'DONE' });
  logs.push(`[PLDMGR] Autoload sequence complete`);
}
if (process.env.MOCK_AUTOLOAD) runAutoload();

// --- API Routes ---

app.get('/getip', (req, res) => {
  res.send('127.0.0.1');
});

app.get('/version', (req, res) => {
  res.send('1.0.2-mock');
});

app.get('/list_payloads', (req, res) => {
  res.json({
    self: { id: 'pldmgr', running_version: '0.8.0', pending_version: '', firmware: FIRMWARE },
    items, usb, payloads: [...items.map(item => item.path), ...usb],
  });
});

app.get('/autoload_status', (req, res) => {
  res.json(autoloadStatus);
});

app.get('/get_config', (req, res) => {
  res.json({
    AUTOLOAD_RETURN_TO_DASHBOARD: false,
    AUTOLOAD_RETURN_HOME: false,
    AUTOLOAD_ENABLED: true,
    AUTOLOAD_LIST: autoloadList.join(','),
    LAST_REPOSITORY_UPDATE: lastRepositoryUpdate,
    AUTO_INSTALL_APP: true,
    MULTI_SOURCES_ENABLED: true
  });
});

app.get('/repository_icons', (req, res) => {
  const items = req.query.source === 'default' ? remoteRepository : req.query.source === 'source_community' ? communityRepository : null;
  if (!items) return res.status(404).json({ icons: {} });
  res.json({ icons: req.query.source === 'default' ? remoteIcons : {} });
});
app.post('/repository_cache_clear', (req, res) => res.json({ ok: true }));

app.get('/repository_payloads', (req, res) => {
  // Return source-grouped format (multi-source mode always on in mock)
  res.json({
    sources: [
      {
        id: 'default',
        name: 'Official Repository',
        url: CATALOG,
        last_update: lastRepositoryUpdate,
        error: false,
        icons_revision: 'mock-icons-v1',
        payloads: remoteRepository.map(p => ({ ...p, ...firmwareOf(p), source_id: 'default', source_name: 'Official Repository' }))
      },
      {
        id: 'source_community',
        name: 'Community Payloads',
        url: 'https://example.com/community-payloads.json',
        last_update: lastRepositoryUpdate,
        error: false,
        icons_revision: 'mock-icons-v1',
        payloads: communityRepository.map(p => ({ ...p, ...firmwareOf(p), source_id: 'source_community', source_name: 'Community Payloads' }))
      }
    ]
  });
});

app.post('/repository_refresh', (req, res) => {
  lastRepositoryUpdate = Math.floor(Date.now() / 1000);
  logs.push(`[PLDMGR] Repository manually refreshed`);
  res.json({
    sources: [
      {
        id: 'default',
        name: 'Official Repository',
        url: CATALOG,
        last_update: lastRepositoryUpdate,
        error: false,
        icons_revision: 'mock-icons-v1',
        payloads: remoteRepository.map(p => ({ ...p, ...firmwareOf(p), source_id: 'default', source_name: 'Official Repository' }))
      },
      {
        id: 'source_community',
        name: 'Community Payloads',
        url: 'https://example.com/community-payloads.json',
        last_update: lastRepositoryUpdate,
        error: false,
        icons_revision: 'mock-icons-v1',
        payloads: communityRepository.map(p => ({ ...p, ...firmwareOf(p), source_id: 'source_community', source_name: 'Community Payloads' }))
      }
    ]
  });
});

app.get('/sources_list', (req, res) => {
  res.json({ sources: mockSources });
});

app.post('/sources_set', (req, res) => {
  const { sources } = req.body;
  if (Array.isArray(sources)) {
    mockSources = sources;
    logs.push(`[PLDMGR] Sources updated: ${sources.length} sources`);
  }
  res.send('OK');
});

app.post('/sources_add', (req, res) => {
  const { url } = req.query;
  if (!url) return res.status(400).json({ ok: false, message: 'Missing url' });
  // Mock: always succeed with a fake source name derived from the URL
  const fakeName = `Community Source (${new URL(url).hostname})`;
  const newSource = { id: `source_${Date.now()}`, name: fakeName, url, removable: true };
  mockSources.push(newSource);
  logs.push(`[PLDMGR] Source added: ${fakeName}`);
  res.json({ ok: true, name: fakeName });
});

app.post('/sources_remove', (req, res) => {
  const idx = parseInt(req.query.index);
  if (isNaN(idx) || idx <= 0 || idx >= mockSources.length) {
    return res.status(400).json({ ok: false, message: 'Invalid index or cannot remove default source' });
  }
  const removed = mockSources.splice(idx, 1);
  logs.push(`[PLDMGR] Source removed: ${removed[0]?.name}`);
  res.json({ ok: true, message: 'OK' });
});

app.post('/repository_install', (req, res) => {
  const { filename, id } = req.query, idOf = p => p.name.toLowerCase().replace(/[^a-z0-9._]+/g, '-');
  const entry = [...remoteRepository, ...communityRepository].find(p => p.filename === filename || idOf(p) === id);
  if (!entry) return res.status(400).json({ ok: false, message: 'Payload not found' });
  if (updates.items.some(item => item.pinned && item.kind === 'repo' && item.slot.startsWith(`repo/${id}@`))) {
    return res.json({ ok: false, blocked: 'pinned', message: `${entry.name} follows its own repository` });
  }
  if (firmwareOf(entry).fw === 'incompatible' && req.query.force !== '1') {
    return res.json({ ok: false, blocked: 'incompatible', message: `${entry.name} ${entry.version} is for firmware 1.00 to 13.60, this console runs ${FIRMWARE}` });
  }
  logs.push(`[PLDMGR] Repository install requested: ${entry.filename}`);
  res.json({ ok: true, message: `Installed ${entry.filename}` });
});

app.post('/set_config', (req, res) => {
  console.log('Received Config:', req.body);
  logs.push(`[PLDMGR] Config updated: ${JSON.stringify(req.body)}`);
  res.send('OK');
});

app.post(/^\/loadpayload:(.*)/, (req, res) => {
  const path = req.params[0];
  logs.push(`[PLDMGR] Executing payload: ${path}`);
  res.send('OK');
});

app.post('/manage\\:delete', (req, res) => {
  const filename = req.query.filename;
  logs.push(`[PLDMGR] Deleted payload: ${filename}`);
  res.send('OK');
});

app.post('/manage\\:upload', (req, res) => {
  const filename = req.query.filename;
  logs.push(`[PLDMGR] Uploaded payload: ${filename}`);
  res.send('OK');
});

app.post('/abort', (req, res) => {
  logs.push(`[PLDMGR] Autoload sequence aborted by user`);
  autoloadRun++;
  Object.assign(autoloadStatus, { state: 'aborted', remaining: -1, remaining_ms: -1000, current: '' });
  res.send('OK');
});

app.post('/autoload_clear', (req, res) => {
  logs.push(`[PLDMGR] Autoload status cleared`);
  autoloadRun++;
  autoloadStatus = { ...AUTOLOAD_IDLE };
  res.send('OK');
});

app.post('/shutdown', (req, res) => {
  logs.push(`[PLDMGR] System shutdown requested`);
  res.send('Shutting down...');
  process.exit(0);
});

// SSE for logs
app.get('/processes_list', (req, res) => res.json({ processes }));
app.get('/history_list', (req, res) => res.json([]));
app.post('/process_kill', (req, res) => res.json({ ok: true }));
app.get('/usb_move_check', (req, res) => res.json({
  status: 'ready', path: req.query.path, filename: path.basename(req.query.path || 'test.elf'),
  folder_exists: false, existing: null,
}));
app.post('/usb_move_perform', (req, res) => res.json({ ok: true, message: 'Mock import complete' }));

// Install from a GitHub release.
app.get('/github_inspect', (req, res) => {
  const repo = String(req.query.repo || '').replace(/^https?:\/\/github\.com\//, '').replace(/\/releases.*$/, '').replace(/\/$/, '');
  if (!github[repo]) return res.json({ ok: false, message: `No release found for ${repo || 'this address'}` });
  res.json({ ok: true, repo, ...github[repo] });
});
app.post('/github_install', (req, res) => {
  const { repo, asset, force } = req.body || {}, release = github[repo];
  if (!release || !release.assets.some(a => a.name === asset)) return res.json({ ok: false, message: 'This release has no such file' });
  if (release.fw === 'incompatible' && !force) return res.json({ ok: false, incompatible: true, message: `${release.version} does not support firmware ${FIRMWARE}` });
  res.json({ ok: true, slot: `local/${asset.replace(/\.[^.]+$/, '')}`, version: release.version });
});

// Automatic updates: in-memory fixture mirroring the native /updates_* contract.
app.get('/updates_status', (req, res) => res.json(updates));
app.post('/updates_check', (req, res) => {
  updates.running = true;
  setTimeout(() => { updates.running = false; updates.last_run = Math.floor(Date.now() / 1000); }, 4000);
  res.json({ ok: true, started: true });
});
app.post('/updates_settings', (req, res) => {
  const body = req.body || {};
  for (const key of ['enabled', 'budget', 'self_update']) if (key in body) updates[key] = body[key];
  for (const [slot, changes] of Object.entries(body.payloads || {})) {
    const item = updates.items.find(entry => entry.slot === slot);
    if (!item || !changes) continue;
    Object.assign(item, changes);
    if ('policy' in changes) { item.policy_explicit = changes.policy !== ''; item.policy = changes.policy || item.policy_default; }
    if ('repo' in changes) item.pinned = changes.repo !== '';
  }
  res.send('OK');
});
app.post('/updates_apply', (req, res) => {
  const item = updates.items.find(entry => entry.slot === req.query.slot);
  if (!item || !item.latest) return res.status(400).json({ ok: false, message: 'No update available; check for updates first' });
  if (item.state === 'incompatible' && req.query.force !== '1') return res.json({ ok: false, incompatible: true, message: item.message });
  item.previous = item.installed; item.has_previous = true; item.installed = item.latest; item.latest = ''; item.state = 'updated';
  res.json({ ok: true, message: `Updated ${item.previous} → ${item.installed}` });
});
app.post('/updates_rollback', (req, res) => {
  const item = updates.items.find(entry => entry.slot === req.query.slot);
  if (!item || !item.has_previous) return res.status(400).json({ ok: false, message: 'No previous version to restore' });
  [item.installed, item.previous] = [item.previous, item.installed];
  item.skip = item.previous; item.state = 'current';
  res.json({ ok: true, message: `Restored ${item.installed}` });
});

app.get('/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const sendLog = (data) => {
    res.write(`data: ${data}\n\n`);
  };

  // Send history
  logs.forEach(sendLog);

  // Poll for new logs
  let lastCount = logs.length;
  const interval = setInterval(() => {
    if (logs.length > lastCount) {
      for (let i = lastCount; i < logs.length; i++) {
        sendLog(logs[i]);
      }
      lastCount = logs.length;
    }
  }, 500);

  req.on('close', () => {
    clearInterval(interval);
  });
});

app.listen(PORT, '127.0.0.1', () => {
  console.log(`\x1b[36m%s\x1b[0m`, `--- Payload Manager Mock Backend ---`);
  console.log(`Running at http://localhost:${PORT}`);
  console.log(`Proxy your Vite requests to this port to test the frontend locally.`);
});

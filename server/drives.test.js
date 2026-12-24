// 0.15 (AT-3): whole drives, for the master only. A folder stands in for drive T: (ATTIC_DRIVES), with a
// share, Windows' folders, a profile and Attic's own data on it. Run: node --test "server/*.test.js"
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { startServer, stopServer, client } = require('./test-util');
const { createSafePath } = require('./safe-path');
const { createFiles } = require('./files');

const PORT = 23000 + Math.floor(Math.random() * 1000);
let server, tmp, drive, master, phone, env;
const put = (p, s = p) => { const f = path.join(drive, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const folder = (c, share, p = '') => c.call('GET', `/api/shares/${share}/folder?path=${encodeURIComponent(p)}`);
const names = r => r.json.items.map(i => i.name).sort();
const files = async c => { for (let i = 0; i < 50; i++) { const r = (await c.call('GET', '/api/files')).json; if (!r.reading) return r.entries; await new Promise(x => setTimeout(x, 100)); } throw new Error('still reading'); };

test.before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'attic-drives-')); drive = path.join(tmp, 't');
  for (const p of ['Shared/Family.jpg', 'Work/plan.pdf', 'Work/tool.dll', 'Windows/wallpaper.jpg', 'Program Files/App/icon.png', 'Users/me/Pictures/cat.jpg', 'Users/me/AppData/Local/cache.png',
    'System Volume Information/x.txt', 'Stuff/Inner/deep.txt']) put(p);
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ host: '127.0.0.1', port: PORT, pairing: { required: false },
    shares: [{ id: 'main', name: 'Main', rootPath: path.join(drive, 'Shared') }, { id: 'inner', name: 'Inner', rootPath: path.join(drive, 'Stuff', 'Inner') }] }));
  env = { ATTIC_CONFIG: path.join(tmp, 'config.json'), ATTIC_DATA: path.join(drive, 'attic-data'), ATTIC_PORT: String(PORT), ATTIC_DRIVES: JSON.stringify({ T: drive, U: path.join(tmp, 'not-there') }) };
  server = await startServer(env);
  master = client(PORT, '127.0.0.1'); phone = client(PORT, '127.0.0.2');
  await master.call('POST', '/api/setup', { displayName: 'M', username: 'master', password: 'master-pass' });
  await master.call('POST', '/api/session', { mode: 'master', username: 'master', password: 'master-pass' });
  await master.call('POST', '/api/accounts', { displayName: 'P', username: 'phone', password: 'phone-pass', deviceType: 'phone' });
  assert.ok((await phone.call('POST', '/api/session', { mode: 'device', username: 'phone', password: 'phone-pass' })).status < 300);
});
test.after(async () => { if (server) await stopServer(server); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

test('off until the master turns it on; only the master can', async () => {
  assert.deepEqual((await master.call('GET', '/api/drives')).json, { enabled: false, drives: [] });
  assert.equal((await folder(master, 'drive_t')).status, 404);
  assert.equal((await phone.call('PUT', '/api/drives', { enabled: true })).status, 403);
  assert.equal((await phone.call('GET', '/api/drives')).status, 403);
  assert.deepEqual((await master.call('PUT', '/api/drives', { enabled: true })).json, { enabled: true, drives: ['T:'] });
});

test('the master sees everything on the drive, except Attic’s own data and Windows’ hidden folders', async () => {
  const s = (await master.call('GET', '/api/shares')).json.find(x => x.id === 'drive_t');
  assert.ok(s.wholeDrive && s.available && s.name === 'T:');
  assert.deepEqual(names(await folder(master, 'drive_t')), ['Program Files', 'Shared', 'Stuff', 'Users', 'Windows', 'Work']);
  assert.equal((await folder(master, 'drive_t', 'attic-data')).status, 404);
  assert.equal((await master.call('GET', '/api/shares/drive_t/file?path=attic-data/accounts.json')).status, 404);
  assert.equal((await master.download('/api/shares/drive_t/file?path=Work/plan.pdf')).status, 200);
});

test('nobody else sees or reaches a drive, in any way', async () => {
  assert.deepEqual((await phone.call('GET', '/api/shares')).json.map(s => s.id).sort(), ['inner', 'main']);
  for (const p of ['', 'Work', 'Users']) assert.equal((await folder(phone, 'drive_t', p)).status, 404, p);
  assert.equal((await phone.download('/api/shares/drive_t/file?path=Work/plan.pdf')).status, 404);
  assert.equal((await phone.upload('/api/shares/drive_t/file?path=x.txt', 5)).status, 404);
  assert.equal((await phone.call('POST', '/api/shares/drive_t/folder', { name: 'New' })).status, 404);
  assert.equal((await phone.call('POST', '/api/uploads', { shareId: 'drive_t', folder: '', name: 'x.txt', size: 5 })).status, 404);
  assert.equal((await phone.call('POST', '/api/shares/drive_t/trash', { path: 'Work/plan.pdf' })).status, 404);
  assert.equal((await phone.call('POST', '/api/shares/drive_t/move', { path: 'Work/plan.pdf', toShare: 'main', toFolder: '' })).status, 404);
  assert.ok(!(await phone.call('GET', '/api/files')).json.entries.some(e => e.share === 'drive_t'));
  assert.ok(fs.existsSync(path.join(drive, 'Work', 'plan.pdf')));
});

test('a share on the drive stays that share: same owners, listed once', async () => {
  assert.equal((await phone.upload('/api/shares/main/file?path=phones.jpg', 9)).status, 201);
  const r = (await folder(master, 'drive_t', 'shared')).json; // Windows ignores the capitals
  assert.equal(r.share.id, 'main'); assert.equal(r.path, '');
  assert.ok(r.items.every(i => i.share === 'main') && r.items.some(i => i.name === 'phones.jpg' && i.ownerId !== 'acc_master'));
  const all = await files(master);
  assert.equal(all.filter(e => e.name === 'Family.jpg').length, 1);
  // Uploading and moving through the drive's address land in the share, with its records.
  assert.equal((await master.upload('/api/shares/drive_t/file?path=Shared/via.txt', 4)).json.share, 'main');
  const mv = await master.call('POST', '/api/shares/drive_t/move', { path: 'Shared/phones.jpg', name: 'renamed.jpg' });
  assert.deepEqual(mv.json, { share: 'main', path: 'renamed.jpg' });
  assert.ok((await folder(phone, 'main')).json.items.some(i => i.name === 'renamed.jpg'));
});

test('the index has the person’s own files on the drive, not the system’s', async () => {
  const on = (await files(master)).filter(e => e.share === 'drive_t').map(e => e.name).sort();
  assert.deepEqual(on, ['cat.jpg', 'plan.pdf']);
});

test('the master can move, delete and upload on the drive', async () => {
  assert.equal((await master.upload('/api/shares/drive_t/file?path=Work/new.txt', 3)).status, 201);
  assert.equal((await master.call('POST', '/api/shares/drive_t/move', { path: 'Work/new.txt', toFolder: '' })).json.path, 'new.txt');
  assert.equal((await master.call('POST', '/api/shares/drive_t/trash', { path: 'new.txt' })).status, 200);
  assert.ok(!fs.existsSync(path.join(drive, 'new.txt')));
  assert.ok(!names(await folder(master, 'drive_t')).includes('~attic-trash'));
});

test('Windows’ folders, profiles, Attic’s data and folders holding a share can’t be changed', async () => {
  const no = async (what, body, code, to) => { const r = await master.call('POST', `/api/shares/drive_t/${what}`, body); assert.equal(r.json.code, code, JSON.stringify(body) + ' ' + JSON.stringify(r.json)); };
  for (const p of ['Windows', 'windows/wallpaper.jpg', 'Program Files/App', 'Users', 'Users/me', 'Users/me/AppData/Local']) { await no('trash', { path: p }, 'SYSTEM'); await no('move', { path: p, name: 'x' }, 'SYSTEM'); }
  for (const p of ['Stuff', 'Shared']) { await no('trash', { path: p }, 'HAS_SHARE'); await no('move', { path: p, name: 'x' }, 'HAS_SHARE'); }
  await no('trash', { path: 'attic-data' }, 'NOT_FOUND');
  await no('move', { path: 'Work/plan.pdf', toFolder: 'Windows' }, 'SYSTEM');
  assert.equal((await master.upload('/api/shares/drive_t/file?path=Windows/x.txt', 3)).status, 403);
  assert.equal((await master.call('POST', '/api/shares/drive_t/folder?path=Windows', { name: 'x' })).status, 403);
  assert.ok(fs.existsSync(path.join(drive, 'Windows', 'wallpaper.jpg')) && fs.existsSync(path.join(drive, 'Stuff', 'Inner', 'deep.txt')));
});

test('it’s still on after a restart, and turning it off takes the drives away', async () => {
  await stopServer(server); server = await startServer(env);
  assert.equal((await folder(master, 'drive_t')).status, 200);
  assert.deepEqual((await master.call('PUT', '/api/drives', { enabled: false })).json, { enabled: false, drives: [] });
  assert.equal((await folder(master, 'drive_t')).status, 404);
  assert.equal((await folder(master, 'main')).status, 200);
});

test('a real drive root: paths stay on it, and it can be listed', async () => {
  const root = path.parse(process.cwd()).root, shares = [{ id: 'drive_c', name: 'C:', rootPath: root, wholeDrive: true }];
  const safe = createSafePath(shares);
  assert.equal(safe('drive_c', 'Users/me'), path.join(root, 'Users', 'me'));
  for (const bad of ['../x', '..', '/etc', 'a/../../b', 'D:\\x']) assert.equal(safe('drive_c', bad), null, bad);
  const view = { fileVisible: () => true, folderVisible: async () => true, recordOf: () => ({ ownerId: null, uploadedBy: null }) };
  const f = createFiles(shares, safe);
  assert.ok((await f.listFolder('drive_c', '', view)).items.some(i => i.kind === 'folder'));
  const here = path.relative(root, __dirname).split(path.sep).join('/');
  const o = await f.openFile('drive_c', here + '/drives.js', view); await o.handle.close();
  assert.ok(o.size > 0);
});

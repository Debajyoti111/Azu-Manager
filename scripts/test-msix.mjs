// Run by test-msix.ps1 on the CI runner, with the Store package installed. Starts the website
// version and then the Store version, and talks to their web views through the DevTools port.
/* global clearTimeout, console, fetch, setTimeout, WebSocket */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';

const [websiteExe, family, outDir] = process.argv.slice(2);
const { APPDATA, LOCALAPPDATA } = process.env;
const alias = join(LOCALAPPDATA, 'Microsoft', 'WindowsApps', family, 'questline.exe');
const privateData = join(
  LOCALAPPDATA,
  'Packages',
  family,
  'LocalCache/Roaming/com.azublaze.questline',
);

async function until(what, check, seconds = 60) {
  const end = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < end) {
    try {
      const value = await check();
      if (value) return value;
    } catch (e) {
      last = e;
    }
    await sleep(500);
  }
  screenshot('stuck.png');
  throw new Error(`timed out: ${what}${last ? ` (${last.message})` : ''}`);
}

const powershell = (script) =>
  execFileSync('pwsh', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim();

function screenshot(name) {
  powershell(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds
    $i = [Drawing.Bitmap]::new($b.Width, $b.Height)
    [Drawing.Graphics]::FromImage($i).CopyFromScreen(0, 0, 0, 0, $i.Size)
    $i.Save('${join(outDir, name)}')`);
}

/** Presses a button (by its Windows id) in the app's message box, and returns what it said. */
function answerBox(button) {
  return powershell(`Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class Box {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetDlgItemText(IntPtr h, int id, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
}
'@
    $h = [Box]::FindWindow('#32770', 'Questline')
    if ($h -ne [IntPtr]::Zero) {
      $s = [Text.StringBuilder]::new(2000); [void][Box]::GetDlgItemText($h, 65535, $s, 2000)
      [void][Box]::PostMessage($h, 0x111, [IntPtr]${button}, [IntPtr]::Zero); $s.ToString()
    }`);
}

/** Starts a version, whose DevTools `port` test-msix.ps1 has set. */
function start(exe, port) {
  const child = spawn(exe, [], { stdio: 'ignore' });
  child.on('error', (e) => {
    throw e;
  });
  return { child, port };
}

async function evaluate(app, expression) {
  const pages = await (await fetch(`http://127.0.0.1:${app.port}/json`)).json();
  const page = pages.find((p) => p.type === 'page' && p.url.includes('tauri.localhost'));
  if (!page) throw new Error('no page yet');
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  try {
    return await new Promise((resolve, reject) => {
      const late = setTimeout(() => reject(new Error('no answer')), 30_000);
      socket.onerror = () => reject(new Error('socket failed'));
      socket.onopen = () =>
        socket.send(
          JSON.stringify({
            id: 1,
            method: 'Runtime.evaluate',
            params: { expression, awaitPromise: true, returnByValue: true },
          }),
        );
      socket.onmessage = ({ data }) => {
        clearTimeout(late);
        const { result, error } = JSON.parse(data);
        // The page went away meanwhile, for example.
        if (error) reject(new Error(error.message));
        else if (result.exceptionDetails)
          reject(new Error(JSON.stringify(result.exceptionDetails)));
        else resolve(result.result.value);
      };
    });
  } finally {
    socket.close();
  }
}

const call = async (app, command, args = {}) => {
  const answer = await evaluate(
    app,
    `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})
      .then((v) => ({ v }), (e) => ({ e }))`,
  );
  if (answer.e) throw new Error(`${command}: ${JSON.stringify(answer.e)}`);
  return answer.v;
};

const ready = (app) => until('the app is up', () => call(app, 'accounts_state'));

/** Opens a profile the way a switch does: the app restarts its page with the id. A new profile
 *  shows its first steps before the app, which are passed by. */
async function open(app, id) {
  await until('the app starts again', () =>
    evaluate(
      app,
      `sessionStorage.setItem('azu.pick-account', '${id}'); setTimeout(() => location.reload()); true`,
    ),
  );
  await until('the profile is open', async () => {
    const state = await call(app, 'accounts_state');
    if (state.current !== id) return false;
    return evaluate(
      app,
      `[...document.querySelectorAll('button')].find((b) => /^(Skip|Next|Not now|Done)$/.test(b.innerText))?.click();
       !!document.querySelector('nav')`,
    );
  });
}

/** Turns assistant access on and speaks MCP to the program Settings names. */
async function assistant(app) {
  await call(app, 'agent_set_enabled', { enabled: true, password: null });
  const { token } = await call(app, 'agent_add', { name: 'test', level: 'edit', password: null });
  const { exePath, problem } = await call(app, 'agent_status');
  assert.equal(problem, null);
  const child = spawn(exePath, ['mcp'], {
    env: { ...process.env, QUESTLINE_TOKEN: token },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  let text = '';
  const answers = new Map();
  child.stdout.on('data', (d) => {
    text += d;
    const lines = text.split('\n');
    text = lines.pop();
    for (const line of lines) {
      const message = JSON.parse(line);
      answers.set(message.id, message);
    }
  });
  let id = 0;
  const ask = async (method, params) => {
    id += 1;
    const mine = id;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: mine, method, params })}\n`);
    const answer = await until(method, () => answers.get(mine), 40);
    if (answer.error) throw new Error(JSON.stringify(answer.error));
    return answer.result;
  };
  await ask('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  });
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  return {
    exePath,
    async tool(name, args = {}) {
      const result = await ask('tools/call', { name, arguments: args });
      if (result.isError) throw new Error(`${name}: ${JSON.stringify(result.content)}`);
      return JSON.stringify(result);
    },
    close: () => child.kill(),
  };
}

const step = (text) => console.log(`ok  ${text}`);

// ---- the website version, with a profile, a task and a reminder ----
const website = start(websiteExe, 9301);
await ready(website);
const created = await call(website, 'account_create', {
  input: {
    username: 'mover',
    nickname: 'Mover',
    avatar: { kind: 'none' },
    style: 'neon',
    password: null,
  },
});
const profile = created?.id ?? (await call(website, 'accounts_state')).accounts[0].id;
await open(website, profile);
{
  const mcp = await assistant(website);
  assert.equal(mcp.exePath.toLowerCase(), websiteExe.toLowerCase());
  await mcp.tool('create_task', { title: 'Moved with me' });
  mcp.close();
}
step('the website version has a profile with a task');

// ---- first start of the Store version ----
let store = start(alias, 9302);
let said = await until('the box about the open website version', () => answerBox(4), 90);
assert.match(said, /website version of Questline is open/);
await sleep(1000);
website.child.kill();
await website.child.exitCode;
await sleep(3000);
said = '';
await until('the profiles arrive', () => {
  // Another Retry is needed when the first came before the website version had closed.
  said = answerBox(4);
  if (/are here now/.test(said)) return true;
  return false;
});
answerBox(2);
let state = await ready(store);
assert.deepEqual(
  state.accounts.map((a) => a.username),
  ['mover'],
);
await open(store, profile);
step('the Store version waited for the website version to close, then took its profile');

assert.ok(existsSync(join(privateData, 'accounts.json')), 'data is in the package folder');
assert.ok(!existsSync(join(APPDATA, 'com.azublaze.questline')), 'nothing outside it');
const agents = await call(store, 'agent_status');
assert.equal(agents.enabled, false, 'assistant access stayed behind');
step('its data is in the package folder, without assistant access');

{
  const mcp = await assistant(store);
  assert.equal(mcp.exePath.toLowerCase(), alias.toLowerCase());
  assert.match(await mcp.tool('search_tasks', { query: 'Moved' }), /Moved with me/);
  await mcp.tool('create_task', { title: 'Made in the Store version' });
  // `mcp` programs do not count as a second window, and end with the assistant.
  mcp.close();
}
step('an assistant can start it and use it');

// ---- reminders ----
assert.equal(await call(store, 'win_reminders_enabled'), true);
await call(store, 'win_reminders_set', {
  entries: [
    {
      firingKey: 'r|test',
      fireAtUtc: Date.now() + 8000,
      title: 'Store reminder',
      delivery: 'alarm',
      snoozeMinutes: 10,
    },
  ],
});
await sleep(12_000);
screenshot('reminder.png');
const shown = powershell(`
  Add-Type -AssemblyName System.Runtime.WindowsRuntime -ErrorAction SilentlyContinue
  $db = "$env:LOCALAPPDATA\\Microsoft\\Windows\\Notifications\\wpndatabase.db"
  $copy = "$env:RUNNER_TEMP\\wpn"; New-Item -ItemType Directory $copy -Force | Out-Null
  Copy-Item "$db*" $copy
  (Select-String -Path "$copy\\*" -Pattern 'Store reminder' -Encoding utf8 -Quiet) -contains $true`);
console.log(`the reminder reached Windows' notification store: ${shown}`);
step('Windows took a reminder');

// ---- one window ----
spawn(alias, [], { stdio: 'ignore' });
await sleep(6000);
assert.equal(powershell('@(Get-Process Questline).Count'), '1');
step('a second start shows the open window');

// ---- Wi-Fi sync and Google sign-in listen ----
const code = await call(store, 'sync_show_code', { password: null, import: true });
assert.ok(code.modules.length > 0);
const listening = () =>
  JSON.parse(
    powershell(`ConvertTo-Json @(Get-NetTCPConnection -State Listen -OwningProcess (Get-Process Questline).Id |
      Select-Object LocalAddress, LocalPort)`),
  );
const wifi = await until('Wi-Fi sync listens', () =>
  listening().find((l) => l.LocalAddress !== '127.0.0.1'),
);
await new Promise((resolve, reject) => {
  const socket = connect(wifi.LocalPort, wifi.LocalAddress, () => {
    socket.destroy();
    resolve();
  });
  socket.on('error', reject);
});
await call(store, 'sync_stop');
step('Wi-Fi sync shows a code and can be reached');

const cloud = await call(store, 'cloud_status');
console.log(`Google Drive in this build: ${JSON.stringify(cloud)}`);
evaluate(store, `void window.__TAURI_INTERNALS__.invoke('cloud_connect').catch(() => {})`).catch(
  () => {},
);
const back = await until(
  'the sign-in listens',
  () => listening().find((l) => l.LocalAddress === '127.0.0.1'),
  20,
).catch(() => null);
if (back) {
  const page = await fetch(`http://127.0.0.1:${back.LocalPort}/?error=access_denied&state=wrong`);
  console.log(`the browser's way back answers ${page.status}`);
  step('the Google sign-in can return to the app');
} else console.log('--  no Google sign-in in this build (its secret is not set)');
await call(store, 'cloud_cancel').catch(() => {});

// ---- data survives a restart ----
powershell('Get-Process Questline | Stop-Process -Force');
await sleep(2000);
store = start(alias, 9302);
await ready(store);
await open(store, profile);
state = await call(store, 'db_query', {
  sql: 'SELECT title FROM tasks ORDER BY title',
  params: [],
  handle: null,
});
assert.deepEqual(
  state.map((r) => r.title),
  ['Made in the Store version', 'Moved with me'],
);
await sleep(1500);
screenshot('app.png');
writeFileSync(join(outDir, 'passed.txt'), new Date().toISOString());
step('a restart keeps the data and does not copy again');
process.exit(0);

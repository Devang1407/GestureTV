// Live hardware check against the TV in .env.
//
// Sends Volume Up then Volume Down through the same Fire TV target the server
// uses, and confirms the change by reading the TV's own audio state
// (`dumpsys audio`). Net volume change is zero. Run: npm run test:live
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { COMMANDS } from '../src/commands.js';
import { loadEnvFile, parseConfig } from '../src/config.js';
import { FireTvTarget } from '../src/targets/firetv/firetv-target.js';

loadEnvFile();
const config = parseConfig(process.env);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function musicVolume() {
  const out = execFileSync(config.adbPath, ['-s', config.tvAddress, 'shell', 'dumpsys audio'], { encoding: 'utf8' });
  const block = out.split('- STREAM_MUSIC:')[1]?.split('- STREAM_')[0] ?? '';
  const device = block.match(/Devices:\s*(\S+)/)?.[1];
  const level = device && block.match(new RegExp(`\\(${device}\\):\\s*(\\d+)`))?.[1];
  if (!level) throw new Error('Could not read STREAM_MUSIC volume from dumpsys audio');
  return { device, level: Number(level) };
}

const target = new FireTvTarget({ ...config, commands: COMMANDS, log: (m) => console.log(`  ${m}`) });
let failed = false;
const check = (ok, msg) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!ok) failed = true;
};

try {
  target.start();
  const deadline = setTimeout(() => { console.error('FAIL  could not connect within 20 s'); process.exit(1); }, 20000);
  while (target.status().state !== 'connected') await once(target, 'state');
  clearTimeout(deadline);

  const st = target.status();
  console.log(`TV: ${st.model} · ${st.fireOs} · ${st.address} · input device: ${st.inputDevice ?? 'none (input keyevent)'}`);

  const before = musicVolume();
  console.log(`Volume (${before.device}) before: ${before.level}`);

  const up = await target.send('volume_up');
  await sleep(600);
  const afterUp = musicVolume();
  check(afterUp.level === before.level + 1 || (before.level === 100 && afterUp.level === 100),
    `volume_up via ${up.mode} in ${up.latencyMs.toFixed(1)} ms → ${afterUp.level}`);

  const down = await target.send('volume_down');
  await sleep(600);
  const afterDown = musicVolume();
  check(afterDown.level === before.level, `volume_down via ${down.mode} in ${down.latencyMs.toFixed(1)} ms → ${afterDown.level} (restored)`);
} catch (err) {
  check(false, err.message);
} finally {
  target.stop();
}
process.exit(failed ? 1 : 0);

import { chromium, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const roomId = randomUUID(), grant = randomUUID();
  const host = await browser.newPage(), bot = await browser.newPage();
  for (const page of [host, bot]) await page.goto('http://127.0.0.1:5173');
  const create = async (page, hostMode, token) => page.evaluate(async ({ roomId, hostMode, token, grant }) => {
    const { MeetingRoom } = await import('/src/lib/room.ts'), { prepareStream } = await import('/src/lib/media.ts');
    const media = await prepareStream();
    window.testState = { people: [], streams: 0, error: '', status: '' };
    const room = new MeetingRoom({ id: roomId, title: 'Admission test', host: hostMode, name: hostMode ? 'Host' : 'Recorder', recorderToken: token, ...media }, {
      participants: p => { window.testState.people = p; }, stream: () => { window.testState.streams++; },
      message: () => {}, status: s => { window.testState.status = s; }, error: e => { window.testState.error = e; }, ended: () => {},
    });
    window.testStop = () => { room.stop(); media.cleanup(); };
    if (hostMode) room.allowRecorders(grant);
    await room.start();
  }, { roomId, hostMode, token, grant });
  await create(host, true);
  await expect.poll(() => host.evaluate(() => window.testState.status), { timeout: 30000 }).toBe('Ready for your guests');
  await create(bot, false, 'incorrect-recorder-grant-12345');
  await expect.poll(() => bot.evaluate(() => window.testState.error), { timeout: 30000 }).toContain('not authorized');
  expect(await host.evaluate(() => window.testState.people.length)).toBe(1);
  expect(await bot.evaluate(() => window.testState.streams)).toBe(0);
  await bot.evaluate(() => window.testStop());
  await create(bot, false, grant);
  await expect.poll(() => bot.evaluate(() => window.testState.streams), { timeout: 30000 }).toBeGreaterThan(0);
  expect(await host.evaluate(() => window.testState.people.filter(p => p.recorder).length)).toBe(1);
  await bot.evaluate(() => window.testStop()); await host.evaluate(() => window.testStop());
  console.log('PASS cloud recorder requires the host grant; rejected recorder receives no meeting media');
} finally { await browser.close(); }

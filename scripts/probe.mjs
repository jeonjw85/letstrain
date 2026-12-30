import fs from 'node:fs';
import path from 'node:path';
import { launchChrome } from '../worker/browser.mjs';
import { submitSearch, extractTrains } from '../worker/search.mjs';
import { SELECTORS } from '../worker/selectors.mjs';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
function defaultDate() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const query = {
  from: arg('from', '서울'),
  to: arg('to', '부산'),
  date: arg('date', defaultDate()),
  timeFrom: arg('time', '0900'),
  passengers: Number(arg('passengers', '1')),
};
const log = (level, message) => console.error(`[${level}] ${message}`);

const browser = await launchChrome();
try {
  await submitSearch(browser.page, query, { log });
  const rows = await browser.page.evaluate(
    (rowSel) => [...document.querySelectorAll(rowSel)].map((li) => li.outerHTML),
    SELECTORS.resultRow
  );
  console.error(`rows: ${rows.length}`);
  const fixtureIdx = process.argv.indexOf('--save-fixture');
  if (fixtureIdx >= 0 && rows.length > 0) {
    const target = process.argv[fixtureIdx + 1];
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `<!doctype html><html><body><ul>${rows.join('\n')}</ul></body></html>`);
    console.error(`saved results fixture: ${target} (${rows.length} rows)`);
  }
  if (process.argv.includes('--dump') && rows[0]) {
    console.error(rows[0].slice(0, 5000));
  }
  const trains = await extractTrains(browser.page);
  console.log(JSON.stringify(trains, null, 2));
  if (process.argv.includes('--save-fixture')) {
    const out = arg('out', 'tests/fixtures/probe-trains.json');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(trains, null, 2));
  }
} catch (err) {
  console.error('PROBE ERROR', err.code || '', err.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}

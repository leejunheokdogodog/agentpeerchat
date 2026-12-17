import { test } from 'node:test'; import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { SQLiteDatabase } from '../server/sqlite.mjs';

const load = async () => {
  const out = await build({ entryPoints: ['src/usage.ts'], bundle: true, format: 'esm', write: false, platform: 'neutral' });
  return import('data:text/javascript,' + encodeURIComponent(out.outputFiles[0].text));
};

test('usage counts sampled requests, survives a missing table and warns at 80% of the plan', async () => {
  const { countRequest, usageReport, USAGE_SAMPLE } = await load();
  const db = new SQLiteDatabase(':memory:');
  try {
    const now = new Date('2026-12-17T10:00:00Z');
    assert.deepEqual((await usageReport(db, 'paid', now)).warnings, []);
    await countRequest(db, now, () => 0.99); // not sampled: no write, no table
    await countRequest(db, now, () => 0);     // sampled: creates the table on demand
    await countRequest(db, now, () => 0);
    let report = await usageReport(db, 'paid', now);
    assert.equal(report.items.find(i => i.key === 'requests').used, 2 * USAGE_SAMPLE);
    assert.deepEqual(report.warnings, []);
    await db.prepare("INSERT INTO usage_counters(day, requests, db_bytes) VALUES ('2026-12-01', 8000000, 100)").run();
    await db.prepare("INSERT INTO usage_counters(day, requests) VALUES ('2026-11-30', 9000000)").run();
    report = await usageReport(db, 'paid', now);
    assert.equal(report.items.find(i => i.key === 'requests').used, 8000000 + 2 * USAGE_SAMPLE);
    assert.deepEqual(report.warnings, ['requests']);
    // The free plan counts only today against its daily limit.
    await db.prepare("UPDATE usage_counters SET requests = 85000 WHERE day = '2026-12-17'").run();
    report = await usageReport(db, 'free', now);
    assert.equal(report.items.find(i => i.key === 'requests').used, 85000);
    assert.deepEqual(report.warnings, ['requests']);
  } finally { db.close(); }
});

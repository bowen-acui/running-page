import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildFallbackSummary,
  buildPrompt,
  generateAiSummary,
  normalizeDeepSeekSummary,
  summarizeActivities,
} from './generate-ai-summary.mjs';

const sampleActivities = [
  {
    run_id: 1,
    name: 'Afternoon Run',
    distance: 5000,
    moving_time: '0:25:00',
    type: 'Run',
    start_date_local: '2026-05-01 16:00:00',
    average_heartrate: 168,
  },
  {
    run_id: 2,
    name: 'Morning Walk',
    distance: 2000,
    moving_time: '0:28:00',
    type: 'Walk',
    start_date_local: '2026-05-02 07:00:00',
    average_heartrate: 110,
  },
  {
    run_id: 3,
    name: 'Morning Run',
    distance: 6500,
    moving_time: '0:32:30',
    type: 'Run',
    start_date_local: '2026-05-03 07:30:00',
    average_heartrate: 172,
  },
];

test('summarizeActivities uses latest-year running activities only', () => {
  const summary = summarizeActivities(sampleActivities);

  assert.equal(summary.year, 2026);
  assert.equal(summary.count, 2);
  assert.equal(summary.distanceKm, 11.5);
  assert.equal(summary.averageHeartRate, 170);
  assert.equal(summary.heartRateSampleSize, 2);
  assert.equal(summary.heartRateCoverage, 1);
  assert.equal(summary.monthly.length, 1);
  assert.equal(summary.recentRuns.length, 2);
});

test('buildFallbackSummary returns concise static advice', () => {
  const fallback = buildFallbackSummary(
    summarizeActivities(sampleActivities),
    null,
    '为了健康体态而跑步，不追求成绩'
  );

  assert.equal(fallback.source, 'local');
  assert.equal(fallback.trainingGoal, '为了健康体态而跑步，不追求成绩');
  assert.ok(fallback.items.length > 0);
  assert.ok(fallback.items.length <= 3);
  assert.match(fallback.items[0], /轻松/);
  assert.match(fallback.items[2], /心率记录不足/);
});

test('summary metadata records the latest run and count used to generate it', () => {
  const summary = summarizeActivities(sampleActivities);
  const fallback = buildFallbackSummary(summary);

  assert.equal(summary.sourceRunCount, 2);
  assert.equal(summary.sourceLatestRunId, 3);
  assert.equal(fallback.sourceRunCount, 2);
  assert.equal(fallback.sourceLatestRunId, 3);
});

test('normalizeDeepSeekSummary keeps at most three useful lines', () => {
  const normalized = normalizeDeepSeekSummary(
    '1. 第一条建议\n2. 第二条建议\n3. 第三条建议\n4. 第四条建议'
  );

  assert.deepEqual(normalized, ['第一条建议', '第二条建议', '第三条建议']);
});

test('buildPrompt constrains DeepSeek to data-backed short advice', () => {
  const prompt = buildPrompt(
    summarizeActivities(sampleActivities),
    '为了健康体态而跑步，不追求成绩'
  );

  assert.match(prompt, /只根据给定 JSON/);
  assert.match(prompt, /健康体态/);
  assert.match(prompt, /下一步行动/);
  assert.match(prompt, /不要建议追求速度/);
  assert.match(prompt, /heartRateSampleSize < 3/);
  assert.match(prompt, /不得仅根据绝对平均心率判断强度高低/);
  assert.match(prompt, /不要标题/);
});

test('generateAiSummary skips regeneration when activities and goal are unchanged', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ai-summary-test-'));
  try {
    const inputPath = join(dir, 'activities.json');
    const targetPath = join(dir, 'ai-summary.json');
    await writeFile(inputPath, JSON.stringify(sampleActivities));

    const first = await generateAiSummary({
      apiKey: '',
      inputPath,
      targetPath,
    });
    assert.equal(first.skipped, undefined);

    const second = await generateAiSummary({
      apiKey: '',
      inputPath,
      targetPath,
    });
    assert.equal(second.skipped, true);
    assert.equal(second.generatedAt, first.generatedAt);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

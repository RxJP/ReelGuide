import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  extractJsonObject,
  fallbackPlan,
  normalizePlan,
} from '../src/pipeline/plan.js';

test('fallbackPlan spreads moments across the clip with template labels', () => {
  const plan = fallbackPlan(120, 'cookbook');
  assert.equal(plan.moments.length, 4);
  assert.deepEqual(
    plan.moments.map((moment) => moment.id),
    ['m1', 'm2', 'm3', 'm4']
  );
  assert.ok(plan.moments.every((moment) => moment.seconds <= 119.8));
  assert.ok(plan.moments[0]!.seconds < plan.moments[3]!.seconds);
  assert.match(plan.moments[0]!.label, /Ingredient/i);
  assert.equal(plan.moments[1]!.time, '00:43');

  const leetcode = fallbackPlan(60, 'leetcode', 2);
  assert.equal(leetcode.moments.length, 2);
  assert.match(leetcode.moments[0]!.label, /Problem/i);

  const tutorial = fallbackPlan(60, 'tutorial');
  assert.equal(tutorial.moments.length, 4);
  assert.match(tutorial.moments[0]!.label, /Overview/i);
  assert.match(tutorial.moments[2]!.label, /Key detail/i);
  assert.match(tutorial.moments[3]!.label, /Wrap-up/i);
  assert.deepEqual(tutorial.outline, [
    'Overview & setup',
    'Core walkthrough',
    'Review & next steps',
  ]);
});

test('normalizePlan clamps, sorts, spaces, dedupes IDs, and caps moments', () => {
  const plan = normalizePlan(
    {
      outline: [' Intro ', '', 'Build'],
      moments: [
        { id: 'm1', seconds: 50, label: ' Finish ', looksFor: 'plating' },
        { id: 'm1', seconds: 4, label: 'Start' },
        { id: 'm1', seconds: 4.2, label: 'Too close' },
        { id: 'bad id!', seconds: 500, label: 'Out of range' },
        { seconds: -5, label: 'Negative' },
      ],
    },
    { durationSeconds: 60, template: 'cookbook', maxMoments: 4 }
  );
  assert.ok(plan);
  assert.deepEqual(plan.outline, ['Intro', 'Build']);
  assert.equal(plan.moments.length, 4);
  assert.ok(plan.moments.every((moment) => moment.seconds >= 0));
  assert.ok(plan.moments.every((moment) => moment.seconds <= 59.8));
  const seconds = plan.moments.map((moment) => moment.seconds);
  assert.deepEqual(seconds, [...seconds].sort((a, b) => a - b));
  assert.equal(new Set(plan.moments.map((moment) => moment.id)).size, 4);
  assert.equal(plan.moments[0]!.seconds, 0);
  assert.equal(plan.moments.find((moment) => moment.label === 'Out of range')?.seconds, 59.8);
  assert.equal(
    plan.moments.some((moment) => moment.label === 'Too close'),
    false
  );

  const capped = normalizePlan(
    { moments: plan.moments },
    { durationSeconds: 60, template: 'cookbook', maxMoments: 2 }
  );
  assert.ok(capped);
  assert.equal(capped.moments.length, 2);
});

test('normalizePlan rejects unusable output and extractJsonObject strips fences', () => {
  assert.equal(
    normalizePlan(
      { moments: [] },
      { durationSeconds: 30, template: 'leetcode' }
    ),
    null
  );
  assert.equal(
    normalizePlan('not an object', {
      durationSeconds: 30,
      template: 'leetcode',
    }),
    null
  );

  const parsed = extractJsonObject('```json\n{"outline":["A"],"moments":[]}\n```');
  assert.deepEqual(parsed, { outline: ['A'], moments: [] });
  assert.deepEqual(extractJsonObject('prefix {"ok":true} suffix'), {
    ok: true,
  });
});

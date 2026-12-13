import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addIds,
  animalsWord,
  chunk,
  describeSources,
  groupByOriginPen,
  namesOf,
  planForward,
  planUndo,
  pruneSelection,
  runGroups,
  selectedAnimals,
  splitByTarget,
  summarizeRuns,
  toggleId,
} from './steerLogic.ts';

const herd = [
  { id: 'a1', name: 'Бурёнка', penId: 'north' },
  { id: 'a2', name: 'Ромашка', penId: 'south' },
  { id: 'a3', name: 'Вольный', penId: null },
  { id: 'a4', name: 'Зорька', penId: 'north' },
];
const pens: Record<string, string> = { north: 'Север', south: 'Юг', east: 'Восток' };

test('toggleId adds and removes without mutating', () => {
  const start = ['a1'];
  assert.deepEqual(toggleId(start, 'a2'), ['a1', 'a2']);
  assert.deepEqual(toggleId(start, 'a1'), []);
  assert.deepEqual(start, ['a1']);
});

test('addIds skips duplicates, also inside the added list', () => {
  assert.deepEqual(addIds(['a1'], ['a1', 'a2', 'a2', 'a3']), ['a1', 'a2', 'a3']);
});

test('pruneSelection drops animals that left the herd', () => {
  assert.deepEqual(pruneSelection(['a1', 'gone'], herd), ['a1']);
});

test('selectedAnimals keeps herd order', () => {
  assert.deepEqual(selectedAnimals(herd, ['a4', 'a1']).map((a) => a.id), ['a1', 'a4']);
});

test('splitByTarget leaves out animals already in the target pen', () => {
  const r = splitByTarget(herd, 'north');
  assert.deepEqual(r.toMove.map((a) => a.id), ['a2', 'a3']);
  assert.equal(r.alreadyThere, 2);
});

test('groupByOriginPen groups by pen, null is its own group', () => {
  const g = groupByOriginPen(herd);
  assert.deepEqual(g.map((x) => [x.penId, x.animals.length]), [['north', 2], ['south', 1], [null, 1]]);
});

test('describeSources names every origin', () => {
  assert.equal(describeSources(herd, (id) => pens[id]), '2 из «Север», 1 из «Юг», 1 без загона');
});

test('animalsWord inflects like Russian', () => {
  assert.equal(animalsWord(1), '1 животное');
  assert.equal(animalsWord(2), '2 животных');
  assert.equal(animalsWord(5), '5 животных');
  assert.equal(animalsWord(11), '11 животных');
  assert.equal(animalsWord(21), '21 животное');
});

test('chunk and planForward respect the 500 ids limit', () => {
  assert.deepEqual(chunk([1, 2, 3], 2), [[1, 2], [3]]);
  const many = Array.from({ length: 501 }, (_, i) => ({ id: `x${i}`, name: 'n', penId: null }));
  const plan = planForward(many, 'east');
  assert.deepEqual(plan.map((g) => g.animalIds.length), [500, 1]);
  assert.ok(plan.every((g) => g.targetPenId === 'east'));
});

test('planUndo makes one call per original pen and reports animals without a pen', () => {
  const { groups, unreturnable } = planUndo(herd);
  assert.deepEqual(groups, [
    { targetPenId: 'north', animalIds: ['a1', 'a4'] },
    { targetPenId: 'south', animalIds: ['a2'] },
  ]);
  assert.deepEqual(unreturnable.map((a) => a.id), ['a3']);
});

test('planUndo with only pen-less animals has nothing to send', () => {
  const r = planUndo([herd[2]]);
  assert.equal(r.groups.length, 0);
  assert.equal(r.unreturnable.length, 1);
});

test('runGroups keeps going after a failed call and summarizeRuns reports it', async () => {
  const groups = [
    { targetPenId: 'north', animalIds: ['a1'] },
    { targetPenId: 'south', animalIds: ['a2'] },
    { targetPenId: 'east', animalIds: ['a3', 'a4'] },
  ];
  const boom = new Error('boom');
  const runs = await runGroups(groups, async (g) => {
    if (g.targetPenId === 'south') throw boom;
    return { updated: g.animalIds.length, skippedOffline: g.animalIds.slice(0, 1) };
  });
  const s = summarizeRuns(runs);
  assert.equal(s.updated, 3);
  assert.deepEqual(s.skippedOffline, ['a1', 'a3']);
  assert.deepEqual(s.failedGroups, [groups[1]]);
  assert.equal(s.firstError, boom);
});

test('namesOf lists names and skips unknown ids', () => {
  assert.deepEqual(namesOf(['a2', 'zzz', 'a1'], herd), ['Ромашка', 'Бурёнка']);
});

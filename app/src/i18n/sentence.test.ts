import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sentence } from './sentence.ts';

test('sentence: first letter up, the rest untouched, Kazakh letters included', () => {
  assert.equal(sentence('нет данных'), 'Нет данных');
  assert.equal(sentence('дерек жоқ'), 'Дерек жоқ');
  assert.equal(sentence('ішкі'), 'Ішкі');
  assert.equal(sentence(''), '');
});

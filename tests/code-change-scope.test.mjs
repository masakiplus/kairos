import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// コードを直すタスクの「変更の範囲」（docs/rules.md §5-5, 2026-12-30）が MCP 規約・API 規約・正本の3か所でそろっていること
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('MCP 規約に「変更の範囲」の書き方と着手前の確認がある', () => {
  const s = read('../src/mcp.js');
  for (const w of ['見出し「変更の範囲」', '変更するファイル: ', '先に終える作業: ', '先行タスク にも結ぶ', '同じファイルを触る: ', '着手の直前に'])
    assert.ok(s.includes(w), w);
});

test('/api/storage/agent の rules にも同じ決まりがある', () => {
  const s = read('../src/d1.js');
  assert.match(s, /Code-change scope \(rules\.md §5-5\)/);
  for (const w of ['変更するファイル: ', '先に終える作業: ', '先行タスク', 'Right before starting']) assert.ok(s.includes(w), w);
});

test('docs/rules.md に §5-5 があり、§5 の依存の例外を明記している', () => {
  const s = read('../docs/rules.md');
  assert.match(s, /## 5-5\. コードを直すタスクの「変更の範囲」/);
  assert.match(s, /例外は §5-2 の AI が作ったサブタスク同士と、§5-5 のコードを直すタスク/);
});

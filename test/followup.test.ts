import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followupMessages, MAX_RESULT_CHARS, MAX_TURNS, parseTurns } from '../src/agent/followup.ts';
import type { AuditEvent } from '../src/audit/store.ts';

const event = (seq: number, kind: AuditEvent['kind'], payload: unknown): AuditEvent => ({ seq, at: '', actor: 'agent', kind, payload });

test('followupMessages: 도구 호출에 단계 번호를 붙이고, 긴 결과는 잘랐다고 표시한다', () => {
  const long = 'x'.repeat(MAX_RESULT_CHARS + 50);
  const [system] = followupMessages(
    [
      event(1, 'investigation_started', { scenario: 'hidden-deploy' }),
      event(2, 'tool_call', { tool: 'list_deploys', args: {}, result: [] }),
      event(3, 'tool_call', { tool: 'get_metrics', args: { service: 'payment-db' }, result: long }),
      event(4, 'verdict', { service: 'payment-api' }),
    ],
    [],
  );
  const record = system!.content.split('조사 기록:\n')[1]!.split('\n');
  const starts = ['단계 1 list_deploys {} → []', '단계 2 get_metrics {"service":"payment-db"} → "xxxx', 'verdict: {"service":"payment-api"}'];
  assert.deepEqual(record.map((l, i) => l.slice(0, starts[i]!.length)), starts);
  assert.equal(record.length, 3);
  assert.equal(record[1]!.length, '단계 2 get_metrics {"service":"payment-db"} → '.length + MAX_RESULT_CHARS + '…(잘림)'.length);
  assert.equal(record[1]!.slice(-'…(잘림)'.length), '…(잘림)');
});

test('parseTurns: 대화 수 상한을 넘으면 거절하고, 받은 필드 밖의 값은 버린다', () => {
  const turn = { role: 'user', content: '질문', extra: '버릴 값' };
  assert.equal(parseTurns(Array(MAX_TURNS + 1).fill(turn)).ok, false);
  assert.deepEqual(parseTurns(Array(MAX_TURNS).fill(turn)), { ok: true, turns: Array(MAX_TURNS).fill({ role: 'user', content: '질문' }) });
});

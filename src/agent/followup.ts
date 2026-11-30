// 결론이 난 조사에 이어 묻는 채팅. 조사 기록을 모델에게 넘길 대화로 바꾼다.
// 대화는 서버에 저장하지 않는다. 브라우저가 지금까지의 대화를 매번 통째로 보낸다

import type { AuditEvent } from '../audit/store.ts';
import type { StreamChatOptions } from './chat-stream.ts';

export type ChatTurn = { role: 'user' | 'assistant'; content: string };
type ModelMessage = StreamChatOptions['messages'][number];

/** 모델 답을 받아 글자마다 onText 로 넘긴다. 테스트에서는 정해 둔 글자를 보내는 가짜로 바꾼다 */
export type StreamChatFn = (messages: ModelMessage[], onText: (text: string) => void, signal: AbortSignal) => Promise<void>;

export const MAX_TURNS = 20;
/** 도구 결과 하나를 모델에게 넘길 때의 글자 수 상한. 로컬 모델의 기본 문맥(4096 토큰)에 기록이 들어가게 줄인다 */
export const MAX_RESULT_CHARS = 600;

const SYSTEM = `장애 조사 결과를 설명하는 도우미다.
- 아래 조사 기록에 있는 사실만 근거로 답한다. 기록에 없는 것은 모른다고 답한다
- 근거는 "단계 N" 처럼 단계 번호로 가리킨다
- 한국어로 짧게 답한다`;

/** 요청 본문의 messages 를 검사한다. 마지막은 사용자의 질문이어야 한다 */
export function parseTurns(value: unknown): { ok: true; turns: ChatTurn[] } | { ok: false; error: string } {
  const error = `messages 는 { role: user|assistant, content: 문자열 } 1~${MAX_TURNS}개, 마지막은 user`;
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_TURNS) return { ok: false, error };
  const valid = value.every(
    (t) => t && (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string' && t.content.trim() !== '',
  );
  if (!valid || value.at(-1).role !== 'user') return { ok: false, error };
  return { ok: true, turns: value.map(({ role, content }) => ({ role, content })) };
}

/** 결론(verdict)이 기록돼 있어야 물을 수 있다. 조사 중이거나 실패한 조사는 근거로 삼을 결론이 없다 */
export function hasVerdict(events: AuditEvent[]): boolean {
  return events.some((e) => e.kind === 'verdict');
}

/** 조사 기록을 시스템 메시지에 넣고 그 뒤에 대화를 잇는다 */
export function followupMessages(events: AuditEvent[], turns: ChatTurn[]): ModelMessage[] {
  return [{ role: 'system', content: `${SYSTEM}\n\n조사 기록:\n${describe(events)}` }, ...turns];
}

/** 단계 번호는 도구 호출 순서이고 화면의 단계 번호와 같다 */
function describe(events: AuditEvent[]): string {
  let step = 0;
  return events
    .filter((e) => e.kind !== 'investigation_started')
    .map((e) => {
      if (e.kind !== 'tool_call') return `${e.kind}: ${JSON.stringify(e.payload)}`;
      const { tool, args, result } = e.payload as { tool: string; args: unknown; result: unknown };
      return `단계 ${++step} ${tool} ${JSON.stringify(args)} → ${clip(JSON.stringify(result))}`;
    })
    .join('\n');
}

function clip(s: string): string {
  return s.length <= MAX_RESULT_CHARS ? s : `${s.slice(0, MAX_RESULT_CHARS)}…(잘림)`;
}

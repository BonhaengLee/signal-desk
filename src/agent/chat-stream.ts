// OpenAI 호환 /chat/completions 스트리밍 응답을 읽어 글자가 도착할 때마다 넘긴다.
// 바이트 조각과 메시지 경계 처리는 SSE 파서의 connect 가 맡는다.
import { connect, type SseMessage } from '../client/sse.ts';

export interface StreamChatOptions {
  baseUrl: string; // 예: http://127.0.0.1:11434/v1
  model: string;
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[];
  onText: (text: string) => void;
  apiKey?: string; // 로컬 ollama 처럼 키가 없는 서버도 있다
  // 추론 모델은 'none' 을 주지 않으면 답 앞에서 추론을 길게 한다. 이 값을 거부하는 서버가 있을 수 있어 줄 때만 보낸다
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high';
  signal?: AbortSignal;
}

/** 스트리밍 메시지 한 통에서 쓰는 필드 */
type ChatChunk = {
  error?: { message?: string };
  choices?: { delta?: { content?: string }; finish_reason?: string | null }[];
};

/** 답이 끝까지 도착하면 끝난다. HTTP·서버 오류, 중단, 잘린 답은 예외를 던진다.
 *  시간 제한은 두지 않는다. 필요하면 signal 에 AbortSignal.timeout 을 넘긴다 */
export async function streamChat(opts: StreamChatOptions): Promise<void> {
  let finishReason: string | undefined;

  function onMessage({ data }: SseMessage) {
    const chunk = readChunk(data);
    finishReason = chunk.finishReason ?? finishReason;
    if (chunk.text) opts.onText(chunk.text);
  }

  // 읽는 도중 예외가 나도 모델 요청이 남지 않도록 끝날 때 항상 끊는다
  const request = new AbortController();
  const signal = opts.signal ? AbortSignal.any([opts.signal, request.signal]) : request.signal;
  try {
    await connect(`${opts.baseUrl}/chat/completions`, onMessage, requestInit(opts, signal));
  } finally {
    request.abort();
  }

  // connect 는 메시지 사이에서 중단을 알아차렸거나 서버가 끝 표시 없이 응답을 닫으면 예외 없이 끝난다.
  // 중단을 먼저 확인해야 사용자가 멈춘 답이 '잘림' 오류로 보이지 않는다
  opts.signal?.throwIfAborted();
  assertComplete(finishReason);
}

function requestInit({ apiKey, model, messages, reasoningEffort }: StreamChatOptions, signal: AbortSignal): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
    // 값이 undefined 인 reasoning_effort 는 JSON 에서 빠진다
    body: JSON.stringify({ model, messages, temperature: 0, stream: true, reasoning_effort: reasoningEffort }),
    signal,
  };
}

/** 메시지 한 통에서 글자와 끝난 이유를 꺼낸다. 서버가 오류를 보냈으면 던진다 */
function readChunk(data: string | undefined): { text?: string; finishReason?: string } {
  if (!data || data === '[DONE]') return {};
  const { error, choices } = JSON.parse(data) as ChatChunk;
  if (error) throw new Error(`모델 서버 오류: ${error.message ?? JSON.stringify(error)}`);
  return { text: choices?.[0]?.delta?.content, finishReason: choices?.[0]?.finish_reason ?? undefined };
}

/** stop 으로 끝난 답만 완성으로 본다 */
function assertComplete(finishReason: string | undefined): void {
  if (finishReason === 'stop') return;
  if (!finishReason) throw new Error('답이 끝까지 오지 않고 잘렸습니다');
  if (finishReason === 'length') throw new Error('답이 길이 상한에 걸려 잘렸습니다');
  throw new Error(`답이 중간에 멈췄습니다: ${finishReason}`);
}

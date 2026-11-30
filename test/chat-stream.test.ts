import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { streamChat } from '../src/agent/chat-stream.ts';

const line = (choice: object) => `data: ${JSON.stringify({ choices: [choice] })}\n\n`;
const text = (content: string) => line({ delta: { content }, finish_reason: null });
const STOP = line({ delta: {}, finish_reason: 'stop' });
const DONE = 'data: [DONE]\n\n';

/** 1초 안에 끝나지 않으면 실패한다 */
function within<T>(promise: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('1초 안에 끝나지 않음')), 1000)));
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** 정해 둔 응답을 size 바이트씩 잘라 보내는 가짜 모델 서버. 받은 요청 본문을 돌려준다.
 *  hang 이면 응답을 닫지 않는다. closed 는 연결이 닫히면 끝난다 */
async function withModel(
  wire: string,
  fn: (baseUrl: string, closed: Promise<void>) => Promise<void>,
  { status = 200, size = 7, hang = false } = {},
) {
  let request: Record<string, unknown> = {};
  let onClose = () => {};
  const closed = new Promise<void>((r) => (onClose = r));
  const server = http.createServer(async (req, res) => {
    res.on('close', onClose);
    let body = '';
    for await (const chunk of req) body += chunk;
    request = { url: req.url, auth: req.headers.authorization, ...JSON.parse(body) };
    res.writeHead(status, { 'Content-Type': 'text/event-stream' });
    const bytes = new TextEncoder().encode(wire);
    for (let i = 0; i < bytes.length; i += size) {
      res.write(bytes.slice(i, i + size));
      await new Promise((r) => setTimeout(r, 1));
    }
    if (!hang) res.end();
  });
  await new Promise<void>((r) => server.listen(0, r));
  try {
    await fn(`http://localhost:${(server.address() as AddressInfo).port}/v1`, closed);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
  return request;
}

async function read(baseUrl: string) {
  const got: string[] = [];
  await streamChat({ baseUrl, model: 'm', messages: [{ role: 'user', content: '질문' }], onText: (t) => got.push(t) });
  return got;
}

test('streamChat: 잘게 잘려 와도 글자를 순서대로 넘기고 끝 메시지와 [DONE] 은 넘기지 않는다', async () => {
  let got: string[] = [];
  const request = await withModel(text('payment-db ') + text('지연이 ') + text('늘었습니다.') + STOP + DONE, async (url) => {
    got = await read(url);
  });
  assert.deepEqual(got, ['payment-db ', '지연이 ', '늘었습니다.']);
  assert.equal(request.url, '/v1/chat/completions');
  assert.equal(request.stream, true);
  assert.equal(request.model, 'm');
  assert.equal(request.auth, undefined); // 키를 주지 않으면 Authorization 헤더를 보내지 않는다

  assert.equal('reasoning_effort' in request, false);

  const withOptions = await withModel(STOP + DONE, (url) =>
    streamChat({ baseUrl: url, model: 'm', messages: [], apiKey: 'k', reasoningEffort: 'none', onText: () => {} }),
  );
  assert.equal(withOptions.auth, 'Bearer k');
  assert.equal(withOptions.reasoning_effort, 'none');
});

test('streamChat: HTTP 오류는 예외로 알린다', async () => {
  await withModel('', (url) => assert.rejects(read(url), /HTTP 500/), { status: 500 });
});

test('streamChat: 끝 표시 없이 끊기면 받은 글자가 있어도 예외를 던진다', async () => {
  await withModel(text('payment-db '), (url) => assert.rejects(read(url), /잘렸/));
});

test('streamChat: stop 이 아닌 이유로 멈춘 답은 완성으로 치지 않는다', async () => {
  for (const [reason, message] of [['length', /길이 상한/], ['content_filter', /content_filter/]] as const) {
    const wire = text('payment-db ') + line({ delta: {}, finish_reason: reason }) + DONE;
    await withModel(wire, (url) => assert.rejects(read(url), message));
  }
});

test('streamChat: 도중에 온 서버 오류는 그 내용을 담아 알리고 연결을 끊는다', async () => {
  const wire = text('payment-db ') + 'data: {"error":{"message":"model crashed"}}\n\n';
  await withModel(
    wire,
    async (url, closed) => {
      await assert.rejects(within(read(url)), /model crashed/);
      await within(closed);
    },
    { hang: true },
  );
});

test('streamChat: 사용자가 중단하면 잘림 오류가 아니라 AbortError 로 끝난다', async () => {
  // 중단 시점에 따라 경로가 둘이다. 남은 메시지가 같은 조각에 있으면 connect 는 조용히 끝나고,
  // 다음 조각을 기다리는 중이면 읽기가 AbortError 를 던진다. 둘 다 확인한다
  for (const size of [10_000, 7]) {
    const ac = new AbortController();
    await withModel(
      text('a') + text('b') + STOP + DONE,
      (url) =>
        assert.rejects(
          streamChat({ baseUrl: url, model: 'm', messages: [], signal: ac.signal, onText: () => ac.abort() }),
          { name: 'AbortError' },
        ),
      { size },
    );
  }

  // 서버가 응답을 닫지 않아도 중단하면 바로 끝나고 연결이 끊겨야 한다
  const ac = new AbortController();
  await withModel(
    text('a'),
    async (url, closed) => {
      const chat = streamChat({ baseUrl: url, model: 'm', messages: [], signal: ac.signal, onText: () => ac.abort() });
      await assert.rejects(within(chat), { name: 'AbortError' });
      await within(closed);
    },
    { hang: true },
  );
});

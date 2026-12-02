import assert from 'node:assert/strict';
import test from 'node:test';
import { ExecutionsService } from '../dist/executions/executions.service.js';
import { ExecutionsController } from '../dist/executions/executions.controller.js';
import { PlatformDocsController } from '../dist/persistence/platform-docs.controller.js';
import {
  describeLlmDocModel,
  nestLlmConfigFromDoc,
  nestLlmConfigFromCandidate,
} from '../dist/executions/llm.client.js';

const originalFetch = globalThis.fetch;
const originalEnv = {
  baseUrl: process.env.LLM_BASE_URL,
  apiKey: process.env.LLM_API_KEY,
  model: process.env.LLM_MODEL,
  testTimeout: process.env.LLM_TEST_TIMEOUT_MS,
};

/** 模型配置拆在 app_setting('llm-selection') 和 llm_model_config 里；这里按同样的形状喂给服务 */
function fakePrisma(payload) {
  const writes = [];
  const { platformModels = [], customModels = [], ...top } = payload ?? {};
  const rows = [
    ...platformModels.map(({ id, ...model }, position) => ({ scope: 'platform', position, modelId: id, ...model })),
    ...customModels.map(({ id, ...model }, position) => ({ scope: 'custom', position, modelId: id, ...model })),
  ];
  return {
    writes,
    appSetting: { findUnique: async () => (Object.keys(top).length ? { value: top } : null) },
    llmModelConfig: { findMany: async ({ where }) => rows.filter((row) => row.scope === where.scope) },
    execution: { upsert: async (args) => writes.push(args) },
    $executeRaw: async () => 1,
  };
}

function fakeStreamResponse() {
  return new Response(
    'data: {"choices":[{"delta":{"content":"OK"}}]}\n\n' +
      'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
}

test.afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalEnv.baseUrl === undefined) delete process.env.LLM_BASE_URL;
  else process.env.LLM_BASE_URL = originalEnv.baseUrl;
  if (originalEnv.apiKey === undefined) delete process.env.LLM_API_KEY;
  else process.env.LLM_API_KEY = originalEnv.apiKey;
  if (originalEnv.model === undefined) delete process.env.LLM_MODEL;
  else process.env.LLM_MODEL = originalEnv.model;
  if (originalEnv.testTimeout === undefined) delete process.env.LLM_TEST_TIMEOUT_MS;
  else process.env.LLM_TEST_TIMEOUT_MS = originalEnv.testTimeout;
});

test('workspace model credentials win over deployment env and stay paired', async () => {
  process.env.LLM_BASE_URL = 'https://env.example/v1';
  process.env.LLM_API_KEY = 'env-key';
  process.env.LLM_MODEL = 'env-model';
  const payload = {
    model: 'qwen-test',
    platformModels: [
      { id: 'qwen-test', baseUrl: 'https://db.example/v1', apiKey: 'db-key', enabled: true },
      { id: 'other-test', baseUrl: 'https://other.example/v1', apiKey: 'other-key', enabled: true },
    ],
    customModels: [],
  };
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return fakeStreamResponse();
  };
  const service = new ExecutionsService(fakePrisma(payload));
  const events = [];
  for await (const event of service.createStream({
    workspaceId: 'ws-cn-marketing',
    chatId: 'chat-test',
    message: 'hello',
    planSteps: ['connect'],
    actionType: 'knowledge',
  })) events.push(event);

  assert.equal(events.at(-1)?.type, 'done');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://db.example/v1/chat/completions');
  const request = JSON.parse(calls[0].init.body);
  assert.equal(request.model, 'qwen-test');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer db-key');
});

test('chat execution honors the selected model and resolves its own credentials', async () => {
  const payload = {
    model: 'first',
    platformModels: [
      { id: 'first', baseUrl: 'https://first.example/v1', apiKey: 'first-key', enabled: true },
      { id: 'second', baseUrl: 'https://second.example/v1', apiKey: 'second-key', enabled: true },
    ],
  };
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return fakeStreamResponse();
  };
  const service = new ExecutionsService(fakePrisma(payload));
  for await (const _event of service.createStream({
    workspaceId: 'ws-cn-marketing',
    chatId: 'chat-test',
    message: 'hello',
    model: 'second',
    planSteps: ['connect'],
    actionType: 'knowledge',
  })) {
    // consume the stream
  }
  assert.equal(calls[0].url, 'https://second.example/v1/chat/completions');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer second-key');
});

test('Agent 材料仅按上传正文提炼，旧 Skill 调用仍可按名称提炼', async () => {
  const service = new ExecutionsService(fakePrisma({
    model: 'test',
    platformModels: [{ id: 'test', baseUrl: 'https://model.example/v1', apiKey: 'test-key', enabled: true }],
  }));
  const prompts = [];
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(init.body);
    prompts.push(request.messages.find((message) => message.role === 'user').content);
    const content = JSON.stringify({ capabilities: [
      { label: '趋势研判', confidence: 0.9 },
      { label: '需求盘点', confidence: 0.2 },
      { label: '词表外', confidence: 1 },
    ] });
    const frame = JSON.stringify({ choices: [{ delta: { content } }] });
    return new Response('data: ' + frame + '\n\ndata: [DONE]\n\n');
  };

  const metadata = { name: '资产配置名称', description: '资产配置描述' };
  const empty = await service.tagSkillHub('ws', { ...metadata, source: 'agent-material', instructions: ' ' });
  assert.equal(empty.ok, false);
  assert.equal(prompts.length, 0);

  const tagged = await service.tagSkillHub('ws', {
    ...metadata, source: 'agent-material', instructions: '材料内的趋势研判证据',
  });
  assert.deepEqual(tagged.tags.capabilities, ['趋势研判']);
  assert.match(prompts[0], /材料内的趋势研判证据/);
  assert.doesNotMatch(prompts[0], /资产配置名称|资产配置描述/);

  const skill = await service.tagSkillHub('ws', metadata);
  assert.equal(skill.ok, true);
  assert.match(prompts[1], /资产配置名称/);
  assert.match(prompts[1], /资产配置描述/);
});

test('an empty workspace document falls back to a complete env config', async () => {
  process.env.LLM_BASE_URL = 'https://env.example/v1';
  process.env.LLM_API_KEY = 'env-key';
  process.env.LLM_MODEL = 'env-model';
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return fakeStreamResponse();
  };
  const service = new ExecutionsService(fakePrisma({ model: 'qwen-test', platformModels: [] }));
  const events = [];
  for await (const event of service.createStream({
    workspaceId: 'ws-cn-marketing',
    chatId: 'chat-test',
    message: 'hello',
    planSteps: ['connect'],
    actionType: 'knowledge',
  })) events.push(event);

  assert.equal(events.at(-1)?.type, 'done');
  assert.equal(calls[0].url, 'https://env.example/v1/chat/completions');
  assert.equal(JSON.parse(calls[0].init.body).model, 'env-model');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer env-key');
});

test('an explicitly requested unconfigured model does not fall back to deployment env', async () => {
  process.env.LLM_BASE_URL = 'https://env.example/v1';
  process.env.LLM_API_KEY = 'env-key';
  process.env.LLM_MODEL = 'env-model';
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return fakeStreamResponse();
  };
  const service = new ExecutionsService(fakePrisma({
    model: 'missing-model',
    platformModels: [
      { id: 'missing-model', baseUrl: 'https://db.example/v1', apiKey: '', enabled: true },
    ],
  }));
  const result = await service.testLlmConnection('ws-cn-marketing', 'missing-model');

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, 'llm_not_configured');
  assert.equal(calls.length, 0);
});

test('legacy top-level credentials remain valid when only customModels is present', () => {
  const config = nestLlmConfigFromDoc(
    {
      model: 'glm-5.1',
      baseUrl: 'https://legacy.example/v1',
      apiKey: 'legacy-key',
      customModels: [],
    },
    'glm-5.1',
  );
  assert.equal(config?.baseUrl, 'https://legacy.example/v1');
  assert.equal(config?.apiKey, 'legacy-key');
  assert.equal(config?.model, 'glm-5.1');
});

test('candidate probe is ephemeral and uses the same stream transport', async () => {
  const prisma = fakePrisma({});
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return fakeStreamResponse();
  };
  const service = new ExecutionsService(prisma);
  const result = await service.testLlmConnection('ws-cn-marketing', undefined, {
    model: 'candidate-model',
    baseUrl: 'https://candidate.example/v1',
    apiKey: 'candidate-key',
  });

  assert.equal(result.ok, true);
  assert.equal(result.source, 'request');
  assert.equal(result.diagnostics.phase, 'stream');
  assert.equal(result.diagnostics.sseFrames, 1);
  assert.equal(result.diagnostics.tokenDeltas, 1);
  assert.equal(result.diagnostics.contentChars, 2);
  assert.equal(result.diagnostics.reasoningDeltas, 0);
  assert.equal(result.diagnostics.sawDoneMarker, true);
  assert.equal(calls[0].url, 'https://candidate.example/v1/chat/completions');
  const request = JSON.parse(calls[0].init.body);
  assert.equal(request.model, 'candidate-model');
  // 探测必须和聊天 / 智库发同形请求：默认不带 max_tokens，长度交给模型自己决定。
  // 带上一个小上限会让推理模型必然只剩思维链，探测结论就和真实链路对不上。
  assert.equal('max_tokens' in request, false);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer candidate-key');
  assert.equal(prisma.writes.length, 0);
});

test('probe rejects HTTP errors and empty streams without exposing provider bodies', async () => {
  const service = new ExecutionsService(fakePrisma({}));
  globalThis.fetch = async () => new Response(
    JSON.stringify({ error: { message: 'invalid key candidate-key', code: 'invalid_api_key' } }),
    { status: 401, headers: { 'content-type': 'application/json' } },
  );
  const httpResult = await service.testLlmConnection('ws-cn-marketing', undefined, {
    model: 'candidate-model',
    baseUrl: 'https://candidate.example/v1',
    apiKey: 'candidate-key',
  });
  assert.equal(httpResult.ok, false);
  assert.match(httpResult.message, /HTTP 401/);
  assert.doesNotMatch(httpResult.message, /provider-secret-key/);
  assert.equal(httpResult.diagnostics.phase, 'response');
  assert.equal(httpResult.diagnostics.httpStatus, 401);
  assert.equal(httpResult.diagnostics.sseFrames, 0);
  assert.match(httpResult.diagnostics.upstreamSummary, /redacted/);
  assert.match(httpResult.diagnostics.upstreamSummary, /invalid_api_key/);
  assert.doesNotMatch(httpResult.diagnostics.upstreamSummary, /candidate-key/);

  globalThis.fetch = async () => new Response(
    'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
  const emptyResult = await service.testLlmConnection('ws-cn-marketing', undefined, {
    model: 'candidate-model',
    baseUrl: 'https://candidate.example/v1',
    apiKey: 'candidate-key',
  });
  assert.equal(emptyResult.ok, false);
  assert.equal(emptyResult.errorCode, 'llm_test_empty_stream');
  assert.equal(emptyResult.diagnostics.sseFrames, 0);
  assert.equal(emptyResult.diagnostics.sawDoneMarker, true);
});

test('probe unwraps nested undici causes instead of stopping at the wrapper', async () => {
  const service = new ExecutionsService(fakePrisma({}));
  // undici's terminated-state shape: the socket error the operator needs sits
  // two levels down, behind `fetch failed` and a codeless DOMException.
  globalThis.fetch = async () => {
    const socketError = Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' });
    const cancelled = Object.assign(new DOMException('Request was cancelled.'), { cause: socketError });
    throw Object.assign(new TypeError('fetch failed'), { cause: cancelled });
  };
  const result = await service.testLlmConnection('ws-cn-marketing', undefined, {
    model: 'candidate-model',
    baseUrl: 'http://candidate.example/v1',
    apiKey: 'candidate-key',
  });
  assert.equal(result.ok, false);
  assert.equal(result.diagnostics.networkCode, 'UND_ERR_SOCKET');
  assert.match(result.diagnostics.networkSummary, /other side closed/);
  assert.doesNotMatch(result.diagnostics.networkSummary, /fetch failed/);
  assert.doesNotMatch(result.message, /candidate-key/);
});

test('probe surfaces AggregateError members from multi-address connects', async () => {
  const service = new ExecutionsService(fakePrisma({}));
  globalThis.fetch = async () => {
    const aggregate = Object.assign(new AggregateError([
      Object.assign(new Error('connect ENETUNREACH 2001:db8::1:443'), { code: 'ENETUNREACH' }),
      Object.assign(new Error('connect ETIMEDOUT 10.0.0.8:443'), { code: 'ETIMEDOUT' }),
    ], 'all connect attempts failed'));
    throw Object.assign(new TypeError('fetch failed'), { cause: aggregate });
  };
  const result = await service.testLlmConnection('ws-cn-marketing', undefined, {
    model: 'candidate-model',
    baseUrl: 'http://candidate.example/v1',
    apiKey: 'candidate-key',
  });
  assert.equal(result.ok, false);
  assert.equal(result.diagnostics.networkCode, 'ETIMEDOUT');
  assert.match(result.diagnostics.networkSummary, /ENETUNREACH/);
});

test('probe reports safe network causes and timeout diagnostics', async () => {
  const service = new ExecutionsService(fakePrisma({}));
  globalThis.fetch = async () => {
    const cause = Object.assign(new Error('connect ECONNREFUSED 10.0.0.8:443'), {
      code: 'ECONNREFUSED',
    });
    throw Object.assign(new Error('fetch failed'), { cause });
  };
  const networkResult = await service.testLlmConnection('ws-cn-marketing', undefined, {
    model: 'candidate-model',
    baseUrl: 'https://candidate.example/v1',
    apiKey: 'candidate-key',
  });
  assert.equal(networkResult.ok, false);
  assert.equal(networkResult.diagnostics.networkCode, 'ECONNREFUSED');
  assert.match(networkResult.message, /ECONNREFUSED/);
  assert.doesNotMatch(networkResult.message, /candidate-key/);

  process.env.LLM_TEST_TIMEOUT_MS = '1000';
  globalThis.fetch = async (_url, init) =>
    new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), {
        once: true,
      });
    });
  const timeoutResult = await service.testLlmConnection('ws-cn-marketing', undefined, {
    model: 'candidate-model',
    baseUrl: 'https://candidate.example/v1',
    apiKey: 'candidate-key',
  });
  assert.equal(timeoutResult.ok, false);
  assert.equal(timeoutResult.errorCode, 'llm_test_timeout');
  assert.equal(timeoutResult.diagnostics.aborted, true);
  assert.equal(timeoutResult.diagnostics.timeoutMs, 1000);
  assert.match(timeoutResult.message, /1000ms/);
});

test('stream read failures do not get reported as HTTP 200 errors', async () => {
  const service = new ExecutionsService(fakePrisma({}));
  globalThis.fetch = async () => new Response(
    new ReadableStream({
      start(controller) {
        controller.error(Object.assign(new Error('socket closed'), { code: 'ECONNRESET' }));
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
  const result = await service.testLlmConnection('ws-cn-marketing', undefined, {
    model: 'read-error-model',
    baseUrl: 'https://candidate.example/v1',
    apiKey: 'candidate-key',
  });
  assert.equal(result.ok, false);
  assert.equal(result.diagnostics.httpStatus, 200);
  assert.equal(result.diagnostics.networkCode, 'ECONNRESET');
  assert.doesNotMatch(result.message, /HTTP 200/);
});

/**
 * 契约变更：只有思维链、没有正文 = 测试不通过。
 *
 * 旧行为把 reasoning-only 判为 ok，于是出现「后台测试通过，但智库拿不到任何内容」——
 * 推理模型的思维链与正文共用 max_tokens，预算被思考吃光后正文根本不会产生。
 * 测试必须验证业务链路真正消费的东西：正文。
 */
test('reasoning-only SSE is reported as unusable, not as a passing test', async () => {
  const service = new ExecutionsService(fakePrisma({}));
  globalThis.fetch = async () => new Response(
    'data: {"choices":[{"delta":{"reasoning_content":"思考中"}}]}\n\n' +
      'data: {"usage":{"completion_tokens":4}}\n\n' +
      'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
  const result = await service.testLlmConnection('ws-cn-marketing', undefined, {
    model: 'reasoning-model',
    baseUrl: 'https://candidate.example/v1',
    apiKey: 'candidate-key',
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, 'llm_test_reasoning_only');
  assert.match(result.message, /只输出了推理内容/);
  assert.match(result.message, /LLM_MAX_TOKENS/);
  // 诊断字段仍要保留，运维据此判断该调多大预算。
  assert.equal(result.diagnostics.tokenDeltas, 0);
  assert.equal(result.diagnostics.reasoningDeltas, 1);
  assert.equal(result.diagnostics.reasoningChars, 3);
  assert.equal(result.diagnostics.usageOutputTokens, 4);
});

test('usage-only SSE does not masquerade as a usable chat response', async () => {
  const service = new ExecutionsService(fakePrisma({}));
  globalThis.fetch = async () => new Response(
    'data: {"usage":{"completion_tokens":4}}\n\n' +
      'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
  const result = await service.testLlmConnection('ws-cn-marketing', undefined, {
    model: 'usage-only-model',
    baseUrl: 'https://candidate.example/v1',
    apiKey: 'candidate-key',
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, 'llm_test_empty_stream');
  assert.equal(result.diagnostics.usageOutputTokens, 4);
});

test('requested model cannot inherit another model or a disabled entry', () => {
  const payload = {
    model: 'first',
    apiKey: 'legacy-key',
    baseUrl: 'https://legacy.example/v1',
    platformModels: [
      { id: 'first', baseUrl: 'https://first.example/v1', apiKey: '', enabled: true },
      { id: 'disabled', baseUrl: 'https://disabled.example/v1', apiKey: 'disabled-key', enabled: false },
    ],
  };
  assert.equal(nestLlmConfigFromDoc(payload, 'missing'), null);
  assert.equal(nestLlmConfigFromDoc(payload, 'disabled'), null);
  // A model entry with an empty key must not borrow the legacy key from a
  // different snapshot; otherwise a green test could still fail in chat.
  assert.equal(nestLlmConfigFromDoc(payload, 'first'), null);
  assert.equal(nestLlmConfigFromCandidate({ model: 'x', baseUrl: '', apiKey: 'k' }), null);
});

test('when the active snapshot is absent, the server follows the first enabled model', () => {
  const config = nestLlmConfigFromDoc({
    platformModels: [
      { id: 'off', baseUrl: 'https://off.example/v1', apiKey: 'off-key', enabled: false },
      { id: 'on', baseUrl: 'https://on.example/v1', apiKey: 'on-key', enabled: true },
    ],
  });
  assert.equal(config?.model, 'on');
  assert.equal(config?.apiKey, 'on-key');
});

test('workspace LLM credentials are not readable or writable by guests', async () => {
  const docs = {
    me: async (token) =>
      token === 'member-token'
        ? { ok: true, user: { id: 'u-1', platformRole: 'business_user' } }
        : { ok: false, error: '未登录' },
    listDocs: async () => ({ docs: { 'llm-config': { apiKey: 'secret' }, members: [] } }),
    getDoc: async () => ({ kind: 'llm-config', payload: {} }),
    putDoc: async (_workspaceId, _kind, payload) => ({ kind: 'llm-config', payload }),
  };
  const controller = new PlatformDocsController(docs);
  await assert.rejects(
    controller.getOne('llm-config'),
    (error) => error?.getStatus?.() === 401,
  );
  await assert.rejects(
    controller.putOne('llm-config', { payload: {} }),
    (error) => error?.getStatus?.() === 401,
  );
  assert.deepEqual(
    await controller.getOne('llm-config', 'Bearer member-token'),
    { kind: 'llm-config', payload: {} },
  );
  const listed = await controller.list('Bearer member-token');
  assert.equal(listed.docs['llm-config'], undefined);
});

test('the server test route requires a workspace session and never persists a candidate', async () => {
  const calls = [];
  const executions = {
    testLlmConnection: async (...args) => {
      calls.push(args);
      return { ok: true, model: 'candidate-model', source: 'request', message: 'ok' };
    },
  };
  const docs = {
    me: async (token) =>
      token === 'member-token'
        ? { ok: true, user: { id: 'u-1', platformRole: 'business_user' } }
        : { ok: false, error: '未登录' },
  };
  const controller = new ExecutionsController(executions, docs);

  await assert.rejects(
    controller.testLlmConfig({ model: 'candidate-model' }),
    (error) => error?.getStatus?.() === 401,
  );
  const result = await controller.testLlmConfig({
      model: 'candidate-model',
      baseUrl: 'https://candidate.example/v1',
      apiKey: 'candidate-key',
    },
    'Bearer member-token',
  );
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][0], 'ws-cn-marketing');
  assert.equal(calls[0][2].apiKey, 'candidate-key');
});


test('an absent active snapshot skips enabled-but-keyless entries', () => {
  // 「第一个启用的模型」如果没有 Key，选中它等于把工作区推进「未配置」。
  const config = nestLlmConfigFromDoc({
    platformModels: [
      { id: 'keyless', baseUrl: 'https://keyless.example/v1', apiKey: '', enabled: true },
      { id: 'ready', baseUrl: 'https://ready.example/v1', apiKey: 'ready-key', enabled: true },
    ],
  });
  assert.equal(config?.model, 'ready');
  assert.equal(config?.apiKey, 'ready-key');
});

test('the organization default wins over the legacy active-session snapshot', () => {
  const payload = {
    model: 'chat-snapshot',
    defaultModelId: 'org-default',
    platformModels: [
      { id: 'chat-snapshot', baseUrl: 'https://a.example/v1', apiKey: 'a-key', enabled: true },
      { id: 'org-default', baseUrl: 'https://b.example/v1', apiKey: 'b-key', enabled: true },
    ],
  };
  // 没有请求级模型时按组织默认解析，不跟随对话窗口的临时选择。
  assert.equal(nestLlmConfigFromDoc(payload)?.model, 'org-default');
  // 请求显式指定模型时仍以请求为准（聊天/模型测试链路）。
  assert.equal(nestLlmConfigFromDoc(payload, 'chat-snapshot')?.model, 'chat-snapshot');
});

test('describeLlmDocModel names the model and what it is missing', () => {
  const payload = {
    defaultModelId: 'needs-key',
    platformModels: [
      { id: 'needs-key', baseUrl: 'https://k.example/v1', apiKey: '', enabled: true },
      { id: 'needs-base', baseUrl: '', apiKey: 'has-key', enabled: true },
      { id: 'stopped', baseUrl: 'https://s.example/v1', apiKey: 'k', enabled: false },
      { id: 'ready', baseUrl: 'https://r.example/v1', apiKey: 'r-key', enabled: true },
    ],
  };
  assert.deepEqual(describeLlmDocModel(payload), {
    ok: false,
    model: 'needs-key',
    reason: 'model_missing_api_key',
  });
  assert.equal(describeLlmDocModel(payload, 'needs-base').reason, 'model_missing_base_url');
  assert.equal(describeLlmDocModel(payload, 'stopped').reason, 'model_disabled');
  assert.equal(describeLlmDocModel(payload, 'absent').reason, 'model_not_in_catalog');
  assert.equal(describeLlmDocModel(payload, 'absent').model, 'absent');
  assert.deepEqual(describeLlmDocModel(payload, 'ready'), {
    ok: true,
    model: 'ready',
    reason: 'ok',
  });
  assert.equal(describeLlmDocModel(null).reason, 'no_document');
  // 状态判断必须和实际解析一致，否则提示会指向一个能跑的模型。
  for (const id of ['needs-key', 'needs-base', 'stopped', 'absent', 'ready']) {
    assert.equal(
      describeLlmDocModel(payload, id).ok,
      nestLlmConfigFromDoc(payload, id) !== null,
      id,
    );
  }
});

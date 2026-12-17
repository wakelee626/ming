import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {AI_PROVIDERS,resolveAiConfig,isAiConfigured} from '../ai.mjs';
import {initial,simulate,chat,testAiConnectivity} from '../engine.mjs';
import {createGameServer} from '../server.mjs';

const sampleTurn = () => ({
  title: '边防奏报',
  narrative: '各镇整肃军纪，边情稍稳。',
  summary: '整顿边防。',
  delta: [-10, 2, 3, 1],
  reactions: ['边将振奋'],
  delayed: []
});

test('multi-provider: Anthropic Claude native /v1/messages protocol works for test, simulate and chat', async () => {
  const calls = [];
  const fetcher = async (url, opt) => {
    calls.push({ url, headers: opt.headers, body: JSON.parse(opt.body) });
    const isChat = calls.length === 3;
    const isTest = calls.length === 1;
    const payload = isTest
      ? '{"ok":true}'
      : isChat
        ? JSON.stringify({ reply: '臣谨遵圣谕，必当竭诚效力。', loyaltyDelta: 2, relationDelta: 3 })
        : JSON.stringify(sampleTurn());
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: payload }],
      usage: { input_tokens: 100, output_tokens: 50 }
    });
  };

  const env = { AI_PROVIDER: 'anthropic', AI_API_KEY: 'sk-ant-test', AI_MODEL: 'claude-sonnet-4-20250514' };
  const conn = await testAiConnectivity(env, fetcher);
  assert.equal(conn.ok, true);
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].headers['x-api-key'], 'sk-ant-test');
  assert.equal(calls[0].headers['anthropic-version'], '2023-06-01');

  const s = initial();
  const sim = await simulate(s, { mode: 'ai', decree: '整顿边防' }, env, fetcher);
  assert.equal(sim.title, '边防奏报');
  assert.ok(calls[1].body.system.includes('推演官'));
  assert.equal(calls[1].body.messages[0].role, 'user');

  const ch = await chat(s, 'sunchengzong', '卿以为辽东当如何守御？', env, fetcher);
  assert.equal(ch.reply, '臣谨遵圣谕，必当竭诚效力。');
  assert.equal(ch.loyaltyDelta, 2);
});

test('multi-provider: Google Gemini native :generateContent protocol works with x-goog-api-key and JSON mimeType', async () => {
  const calls = [];
  const fetcher = async (url, opt) => {
    calls.push({ url, headers: opt.headers, body: JSON.parse(opt.body) });
    return Response.json({
      candidates: [{
        finishReason: 'STOP',
        content: { parts: [{ text: JSON.stringify(sampleTurn()) }] }
      }]
    });
  };

  const env = { AI_PROVIDER: 'gemini', AI_API_KEY: 'AIza-test-key', AI_MODEL: 'gemini-2.5-flash' };
  const sim = await simulate(initial(), { mode: 'ai', decree: '开海通商' }, env, fetcher);
  assert.equal(sim.title, '边防奏报');
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
  assert.equal(calls[0].headers['x-goog-api-key'], 'AIza-test-key');
  assert.ok(!calls[0].url.includes('AIza-test-key'));
  assert.equal(calls[0].body.generationConfig.responseMimeType, 'application/json');
  assert.ok(calls[0].body.systemInstruction.parts[0].text.includes('推演官'));
});

test('multi-provider: OpenAI o-series uses max_completion_tokens and local Ollama works without API key', async () => {
  const seen = [];
  const fetcher = async (url, opt) => {
    seen.push({ url, headers: opt.headers, body: JSON.parse(opt.body) });
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(sampleTurn()) } }]
    });
  };

  const o3Env = { AI_PROVIDER: 'openai', AI_API_KEY: 'sk-o3', AI_MODEL: 'o3-mini' };
  await simulate(initial(), { mode: 'ai', decree: '查核税赋' }, o3Env, fetcher);
  assert.equal(seen[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(seen[0].body.max_completion_tokens, 2600);
  assert.equal('max_tokens' in seen[0].body, false);

  const ollamaEnv = { AI_PROVIDER: 'ollama', AI_MODEL: 'qwen2.5:14b' };
  assert.equal(isAiConfigured(ollamaEnv), true);
  assert.equal(resolveAiConfig(ollamaEnv).baseUrl, 'http://127.0.0.1:11434/v1');
  await simulate(initial(), { mode: 'ai', decree: '减赋赈灾' }, ollamaEnv, fetcher);
  assert.equal(seen[1].url, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal('Authorization' in seen[1].headers, false);
});

test('multi-provider: HTTP server persists per-user provider choice (Gemini/Claude) and exposes aiProviders', async () => {
  await mkdir('.test-data', { recursive: true });
  const dir = await mkdtemp(path.resolve('.test-data/ming-providers-'));
  let lastUrl = '';
  const fetcher = async (url) => {
    lastUrl = url;
    if (url.includes('generativelanguage.googleapis.com')) {
      return Response.json({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(sampleTurn()) }] } }]
      });
    }
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify(sampleTurn()) }]
    });
  };
  const server = await createGameServer({ dataDir: dir, requireAuth: true, fetcher });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = (route, a, tok) => fetch(base + route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) },
      body: JSON.stringify(a)
    });
    const su = await (await post('/api/signup', { username: '万历', password: 'password123' })).json();
    assert.ok(Array.isArray(su.aiProviders) && su.aiProviders.length === AI_PROVIDERS.length);

    // Online mode still blocks Ollama localhost SSRF
    const badOllama = await post('/api/aitest', { provider: 'ollama', model: 'qwen2.5:14b' }, su.token);
    assert.equal(badOllama.status, 400);

    // User configures Gemini natively
    const gemTest = await (await post('/api/aitest', { provider: 'gemini', apiKey: 'AIza-user', model: 'gemini-2.5-flash' }, su.token)).json();
    assert.equal(gemTest.ok, true);
    assert.match(lastUrl, /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-2\.5-flash:generateContent$/);

    const g = await (await fetch(base + '/api/game', { headers: { Authorization: 'Bearer ' + su.token } })).json();
    assert.equal(g.aiProvider, 'gemini');
    assert.equal(g.aiModel, 'gemini-2.5-flash');
    assert.equal(g.aiVerified, true);

    const turnRes = await post('/api/turn', {
      gameId: g.state.id,
      revision: g.state.revision,
      requestId: crypto.randomUUID(),
      mode: 'ai',
      decree: '修缮边墙'
    }, su.token);
    assert.equal(turnRes.status, 200);
  } finally {
    server.closeAllConnections();
    await new Promise(r => server.close(r));
    await rm(dir, { recursive: true, force: true });
  }
});

test('multi-provider: infers anthropic protocol for /anthropic compatibility endpoints (e.g. DeepSeek Anthropic)', () => {
  const cfg = resolveAiConfig({
    DEEPSEEK_API_KEY: 'sk-test',
    DEEPSEEK_MODEL: 'deepseek-chat',
    DEEPSEEK_BASE_URL: 'https://api.deepseek.com/anthropic'
  });
  assert.equal(cfg.provider, 'anthropic');
  assert.equal(cfg.protocol, 'anthropic');
});

test('multi-provider: loadDotEnvOverride lets project .env override stale OS env vars', async () => {
  await mkdir('.test-data', { recursive: true });
  const dir = await mkdtemp(path.resolve('.test-data/ming-dotenv-'));
  const envFile = path.join(dir, '.env');
  const { writeFile } = await import('node:fs/promises');
  const { loadDotEnvOverride } = await import('../server.mjs');
  try {
    await writeFile(envFile, '# comment\nDEEPSEEK_API_KEY=sk-fresh-from-dotenv\nDEEPSEEK_MODEL="deepseek-chat"\nEMPTY_VAR=\n', 'utf8');
    const target = { DEEPSEEK_API_KEY: 'sk-stale-os-env', EMPTY_VAR: 'keep-me' };
    await loadDotEnvOverride(envFile, target);
    assert.equal(target.DEEPSEEK_API_KEY, 'sk-fresh-from-dotenv');
    assert.equal(target.DEEPSEEK_MODEL, 'deepseek-chat');
    assert.equal(target.EMPTY_VAR, 'keep-me');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// 生效模型与路由组白名单测试：onRequest 路由前匹配 + onProvider 路由后匹配。
import test from "node:test";
import assert from "node:assert/strict";
import { onRequest, onProvider } from "./prompt-override.middleware.js";

const P = "新提示词";
const opt = (extra) => ({ enabled: true, system_prompt: P, ...extra });
const chat = (model) => ({ model, messages: [{ role: "system", content: "原" }] });

test("models / groups 都空时对所有模型生效（兼容旧版）", () => {
  const r = onRequest(chat("deepseek/deepseek-chat"), { protocol: "chat", options: opt({ models: [], groups: [] }) });
  assert.equal(r.messages[0].content, P);
});

test("models 精确匹配：命中替换，不命中原样放行", () => {
  const o = opt({ models: ["deepseek/deepseek-chat"] });
  assert.equal(onRequest(chat("deepseek/deepseek-chat"), { protocol: "chat", options: o }).messages[0].content, P);
  assert.equal(onRequest(chat("openai/gpt-5"), { protocol: "chat", options: o }), undefined);
});

test("models 支持 provider/*、裸名、大小写与 magpie/ 前缀", () => {
  const o = opt({ models: ["DeepSeek/*", "gpt-5"] });
  assert.equal(onRequest(chat("DEEPSEEK/deepseek-v4"), { protocol: "chat", options: o }).messages[0].content, P);
  assert.equal(onRequest(chat("magpie/openai/gpt-5"), { protocol: "chat", options: o }).messages[0].content, P);
  assert.equal(onRequest(chat("anthropic/claude-opus-5"), { protocol: "chat", options: o }), undefined);
});

test("models 用 ctx.model 兜底（请求体没有 model 字段时）", () => {
  const b = { messages: [{ role: "system", content: "原" }] };
  const o = opt({ models: ["deepseek/deepseek-chat"] });
  assert.equal(onRequest(b, { protocol: "chat", model: "deepseek/deepseek-chat", options: o }).messages[0].content, P);
});

test("groups 匹配 group/<id> 与 auto/<id>，裸 id 两者都认", () => {
  const o = opt({ groups: ["group/fast", "claude-opus"] });
  assert.equal(onRequest(chat("group/fast"), { protocol: "chat", options: o }).messages[0].content, P);
  assert.equal(onRequest(chat("auto/claude-opus"), { protocol: "chat", options: o }).messages[0].content, P);
  assert.equal(onRequest(chat("group/other"), { protocol: "chat", options: o }), undefined);
  assert.equal(onRequest(chat("deepseek/deepseek-chat"), { protocol: "chat", options: o }), undefined);
});

test("groups 支持 *、group/*、auto/*", () => {
  assert.equal(onRequest(chat("auto/x"), { protocol: "chat", options: opt({ groups: ["auto/*"] }) }).messages[0].content, P);
  assert.equal(onRequest(chat("group/x"), { protocol: "chat", options: opt({ groups: ["auto/*"] }) }), undefined);
  assert.equal(onRequest(chat("group/x"), { protocol: "chat", options: opt({ groups: ["group/*"] }) }).messages[0].content, P);
  assert.equal(onRequest(chat("group/x"), { protocol: "chat", options: opt({ groups: ["*"] }) }).messages[0].content, P);
});

test('双名单冲突时跳过，手动组和同名自动组彼此独立', () => {
  for (const model of ['group/fast','p/x']) assert.equal(onRequest(chat(model), {protocol:'chat',options:opt({models:['p/x'],groups:['group/fast']})}),undefined);
  for (const pattern of ['group/*','group/fast']) assert.equal(onRequest(chat('auto/fast'),{protocol:'chat',options:opt({groups:[pattern]})}),undefined);
});

test('目录只读取回环地址，仅返回去重的标识', async () => {
  const {_internal:{catalog}}=await import('./catalog.mjs');
  const mock=async url=>{
    assert.equal(url,'http://127.0.0.1:3425/v1/models');
    return {ok:true,json:async()=>({data:[{id:'group/a',name:'private'},{id:'auto/b'},{id:'group/a'},null]})};
  };
  assert.deepEqual(await catalog('127.0.0.1:3425','',mock),['auto/b','group/a']);
  await assert.rejects(catalog('example.com:3425','',mock),/local gateway/);
});

test("agents 白名单与模型/路由组白名单取交集", () => {
  const o = opt({ agents: ["workbuddy"], models: ["deepseek/deepseek-chat"] });
  const ctx = { protocol: "chat", caller: { agent: "claude-code" }, options: o };
  assert.equal(onRequest(chat("deepseek/deepseek-chat"), ctx), undefined);
  ctx.caller.agent = "workbuddy";
  assert.equal(onRequest(chat("deepseek/deepseek-chat"), ctx).messages[0].content, P);
  assert.equal(onRequest(chat("openai/gpt-5"), ctx), undefined);
});

test("只限定 models 且请求走路由组时，onProvider 按实际模型补判", () => {
  const o = opt({ models: ["deepseek/deepseek-chat"] });
  const ctx = { protocol: "chat", options: o, state: {} };
  const body = chat("group/fast");
  assert.equal(onRequest(body, ctx), undefined, "路由前不该提前替换");
  assert.ok(ctx.state.__poScope, "应暂存待判配置");

  // 落到名单里的模型 → 替换
  const r1 = onProvider(chat("group/fast"), {
    protocol: "chat", state: ctx.state,
    provider: { id: "deepseek", model: "deepseek-chat" },
  });
  assert.equal(r1.messages[0].content, P);

  // 落到别的模型 → 不动
  const r2 = onProvider(chat("group/fast"), {
    protocol: "chat", state: ctx.state,
    provider: { id: "openai", model: "gpt-5" },
  });
  assert.equal(r2, undefined);
});

test("onRequest 已命中时不会在 onProvider 重复处理", () => {
  const ctx = { protocol: "chat", options: opt({ models: ["deepseek/deepseek-chat"] }), state: {} };
  const r = onRequest(chat("deepseek/deepseek-chat"), ctx);
  assert.equal(r.messages[0].content, P);
  assert.equal(ctx.state.__poScope, undefined);
  assert.equal(onProvider(r, { protocol: "chat", state: ctx.state, provider: { id: "deepseek", model: "deepseek-chat" } }), undefined);
});

test("debug 打开时输出范围判断，只记标识不记正文", () => {
  const logs = [];
  const old = console.error;
  console.error = (...a) => logs.push(a.join(" "));
  try {
    onRequest(chat("group/fast"), {
      protocol: "chat",
      caller: { agent: "workbuddy" },
      options: opt({ models: ["deepseek/deepseek-chat"], debug: true }),
      state: {},
    });
  } finally {
    console.error = old;
  }
  assert.ok(logs.some((l) => l.includes("[prompt-override-scope]") && l.includes("-> defer")), "应记录 defer 决定");
  assert.ok(!logs.join("\n").includes("原"), "日志不该包含提示词正文");
});

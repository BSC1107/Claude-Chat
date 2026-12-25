'use strict';
// Claude Code（Agent SDK）升級時的把關：我們用到的功能都還在，訊息格式照樣讀得懂。不連網、不花額度
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { normalize } = require('../runtime/claude');

const dir = path.join(__dirname, '..', 'node_modules', '@anthropic-ai', 'claude-agent-sdk');
const skip = fs.existsSync(dir) ? false : '還沒安裝 SDK';
const types = (list) => list.map((e) => e.type);

test('SDK 版本和 package.json 一致，用到的功能都還在', { skip }, async () => {
  assert.strictEqual(
    JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version,
    require('../package.json').dependencies['@anthropic-ai/claude-agent-sdk'],
  );
  const sdk = await import('@anthropic-ai/claude-agent-sdk');
  assert.strictEqual(typeof sdk.query, 'function');
  const text = fs.readFileSync(path.join(dir, 'sdk.d.ts'), 'utf8');
  for (const name of [
    'interrupt',
    'setModel',
    'setPermissionMode',
    'applyFlagSettings',
    'supportedCommands',
    'supportedModels',
    'usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET',
    'close',
  ])
    assert.match(text, new RegExp(`\\b${name}\\(`), name);
  for (const name of [
    'canUseTool',
    'additionalDirectories',
    'includePartialMessages',
    'permissionMode',
    'sessionId',
    'resume',
    'effort',
    'hooks',
    'permissionDecision',
    'updatedPermissions',
    'updatedInput',
    'compact_boundary',
    'modelUsage',
    'background_tasks_changed',
    'stopTask',
    'rewindFiles',
    'enableFileCheckpointing',
    'persistSession',
  ])
    assert.match(text, new RegExp(`\\b${name}\\b`), name);
});
test('Claude 的訊息換成畫面用的事件', () => {
  assert.deepStrictEqual(
    types(normalize({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '好' } } })),
    ['OutputDelta'],
  );
  const m = normalize({
    type: 'assistant',
    message: {
      model: 'm',
      usage: { input_tokens: 1, cache_read_input_tokens: 2 },
      content: [
        { type: 'text', text: '好' },
        { type: 'tool_use', id: 't', name: 'Read', input: {} },
      ],
    },
  });
  assert.deepStrictEqual(types(m), ['ModelReported', 'Text', 'ToolStarted', 'MessageDone']);
  assert.strictEqual(m[3].context, 3);
  assert.strictEqual(
    normalize({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', is_error: true, content: '壞' }] } })[0].output,
    '壞',
  );
  const tasks = [
    { task_id: 'a', description: '跑測試' },
    { task_id: 'b', description: '一直掛著的', ambient: true },
  ];
  assert.deepStrictEqual(normalize({ type: 'system', subtype: 'background_tasks_changed', tasks }), [
    { type: 'Background', tasks: [{ id: 'a', text: '跑測試' }] },
  ]);
  assert.deepStrictEqual(types(normalize({ type: 'result', subtype: 'success' })), ['RunCompleted']);
  assert.deepStrictEqual(types(normalize({ type: 'result', subtype: 'error_during_execution' })), ['RunFailed']);
  assert.deepStrictEqual(types(normalize({ type: '以後才有的' })), ['Activity']);
  assert.deepStrictEqual(normalize(null), []);
});

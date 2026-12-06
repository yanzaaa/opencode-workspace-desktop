const test = require('node:test');
const assert = require('node:assert/strict');
const {parseBlocks, parseInline} = require('../markdown.js');

test('drops unsafe link schemes and keeps https links', () => {
  const tokens = parseInline('[bad](javascript:alert(1)) [good](https://example.com)');
  const links = tokens.filter(token => token.type === 'link');
  assert.deepEqual(links.map(link => link.href), ['https://example.com']);
});

test('parses fenced code blocks with their language', () => {
  const blocks = parseBlocks('Intro\n\n```js\nconst a = 1\n```');
  assert.deepEqual(blocks[1], {type: 'code', lang: 'js', text: 'const a = 1'});
});

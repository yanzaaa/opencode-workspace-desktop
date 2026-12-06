'use strict';
// Safe Markdown for chat messages: parses to a small token tree and renders with DOM APIs only (no innerHTML).
(function (root) {
  const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^\n]*$/;
  const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const QUOTE = /^ {0,3}>\s?(.*)$/;
  const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
  const TABLE_RULE = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

  function splitRow(line) {
    let row = line.trim();
    if (row.startsWith('|')) row = row.slice(1);
    if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
    const cells = [];
    let current = '';
    let code = false;
    for (let index = 0; index < row.length; index++) {
      const char = row[index];
      if (char === '\\' && row[index + 1] === '|') { current += '|'; index++; continue; }
      if (char === '`') code = !code;
      if (char === '|' && !code) { cells.push(current.trim()); current = ''; continue; }
      current += char;
    }
    cells.push(current.trim());
    return cells;
  }

  function startsBlock(line, next) {
    return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line) ||
      (line.includes('|') && next !== undefined && TABLE_RULE.test(next) && next.includes('-'));
  }

  function parseBlocks(text, depth = 0) {
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
    const blocks = [];
    let index = 0;
    while (index < lines.length) {
      const line = lines[index];
      if (!line.trim()) { index++; continue; }
      const fence = line.match(FENCE);
      if (fence) {
        const marker = fence[1];
        const body = [];
        index++;
        while (index < lines.length && !new RegExp(`^ {0,3}${marker[0]}{${marker.length},}\\s*$`).test(lines[index])) {
          body.push(lines[index]);
          index++;
        }
        index++;
        blocks.push({type: 'code', lang: fence[2].toLowerCase(), text: body.join('\n')});
        continue;
      }
      const heading = line.match(HEADING);
      if (heading) {
        blocks.push({type: 'heading', level: heading[1].length, children: parseInline(heading[2])});
        index++;
        continue;
      }
      if (RULE.test(line)) { blocks.push({type: 'rule'}); index++; continue; }
      if (QUOTE.test(line) && depth < 6) {
        const body = [];
        while (index < lines.length && lines[index].trim() && QUOTE.test(lines[index])) {
          body.push(lines[index].match(QUOTE)[1]);
          index++;
        }
        blocks.push({type: 'quote', children: parseBlocks(body.join('\n'), depth + 1)});
        continue;
      }
      if (line.includes('|') && TABLE_RULE.test(lines[index + 1] || '') && (lines[index + 1] || '').includes('-')) {
        const header = splitRow(line);
        const align = splitRow(lines[index + 1]).map(cell =>
          cell.startsWith(':') && cell.endsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : cell.startsWith(':') ? 'left' : '');
        index += 2;
        const rows = [];
        while (index < lines.length && lines[index].trim() && lines[index].includes('|')) {
          rows.push(splitRow(lines[index]).slice(0, Math.max(header.length, 1)));
          index++;
        }
        blocks.push({type: 'table', align, header: header.map(parseInline),
          rows: rows.map(row => header.map((_, cell) => parseInline(row[cell] || '')))});
        continue;
      }
      const item = line.match(ITEM);
      if (item && depth < 6) {
        const ordered = /\d/.test(item[2]);
        const baseIndent = item[1].length;
        const start = ordered ? Number.parseInt(item[2], 10) : 1;
        const items = [];
        let tight = true;
        while (index < lines.length) {
          const match = lines[index].match(ITEM);
          if (!match || match[1].length !== baseIndent || /\d/.test(match[2]) !== ordered) break;
          const body = [match[3]];
          index++;
          let sawBlank = false;
          while (index < lines.length) {
            const next = lines[index];
            if (!next.trim()) { sawBlank = true; body.push(''); index++; continue; }
            const indent = next.match(/^\s*/)[0].length;
            const nested = next.match(ITEM);
            if (nested && nested[1].length <= baseIndent) break;
            if (indent <= baseIndent && (sawBlank || startsBlock(next, lines[index + 1]))) break;
            if (sawBlank) tight = false;
            sawBlank = false;
            body.push(next.slice(Math.min(indent, baseIndent + 2 + (ordered ? 1 : 0))));
            index++;
          }
          while (body.length && !body[body.length - 1].trim()) body.pop();
          let checked = null;
          const task = body[0].match(/^\[([ xX])\]\s+(.*)$/);
          if (task) { checked = task[1] !== ' '; body[0] = task[2]; }
          items.push({checked, children: parseBlocks(body.join('\n'), depth + 1)});
          if (sawBlank && index < lines.length && lines[index].match(ITEM)?.[1].length === baseIndent) tight = false;
        }
        blocks.push({type: 'list', ordered, start, tight, items});
        continue;
      }
      const paragraph = [];
      while (index < lines.length && lines[index].trim() &&
             (!paragraph.length || !startsBlock(lines[index], lines[index + 1]))) {
        paragraph.push(lines[index].trim());
        index++;
      }
      blocks.push({type: 'paragraph', children: parseInline(paragraph.join('\n'))});
    }
    return blocks;
  }

  const SAFE_URL = /^(https:\/\/|http:\/\/|mailto:)/i;

  function parseInline(text) {
    const tokens = [];
    let buffer = '';
    const flush = () => { if (buffer) { tokens.push({type: 'text', text: buffer}); buffer = ''; } };
    let index = 0;
    while (index < text.length) {
      const char = text[index];
      const rest = text.slice(index);
      if (char === '\\' && /[\\`*_{}[\]()#+\-.!|~>]/.test(text[index + 1] || '')) {
        buffer += text[index + 1];
        index += 2;
        continue;
      }
      if (char === '\n') { flush(); tokens.push({type: 'break'}); index++; continue; }
      if (char === '`') {
        const ticks = rest.match(/^`+/)[0];
        const end = text.indexOf(ticks, index + ticks.length);
        if (end > -1) {
          flush();
          tokens.push({type: 'code', text: text.slice(index + ticks.length, end).replace(/^ (.+) $/, '$1')});
          index = end + ticks.length;
          continue;
        }
      }
      const link = rest.match(/^\[([^\]\n]{1,500})\]\(\s*<?([^)\s>]{1,2000})>?(?:\s+"[^"]*")?\s*\)/);
      if (link) {
        flush();
        if (SAFE_URL.test(link[2])) tokens.push({type: 'link', href: link[2], children: parseInline(link[1])});
        else tokens.push(...parseInline(link[1]));
        index += link[0].length;
        continue;
      }
      const auto = rest.match(/^https?:\/\/[^\s<>()"'`]+[^\s<>()"'`.,;:!?]/);
      if (auto && !/[\w/]$/.test(buffer)) {
        flush();
        tokens.push({type: 'link', href: auto[0], children: [{type: 'text', text: auto[0]}]});
        index += auto[0].length;
        continue;
      }
      const strong = rest.match(/^(\*\*|__)(?=\S)([\s\S]*?\S)\1(?!\1)/);
      if (strong && !(strong[1] === '__' && /\w$/.test(buffer))) {
        flush();
        tokens.push({type: 'strong', children: parseInline(strong[2])});
        index += strong[0].length;
        continue;
      }
      const strike = rest.match(/^~~(?=\S)([\s\S]*?\S)~~/);
      if (strike) {
        flush();
        tokens.push({type: 'del', children: parseInline(strike[1])});
        index += strike[0].length;
        continue;
      }
      const em = rest.match(/^([*_])(?=[^\s*_])([\s\S]*?[^\s\\])\1(?![*_\w])/);
      if (em && !(em[1] === '_' && /\w$/.test(buffer))) {
        flush();
        tokens.push({type: 'em', children: parseInline(em[2])});
        index += em[0].length;
        continue;
      }
      buffer += char;
      index++;
    }
    flush();
    return tokens;
  }

  const KEYWORDS = new Set(('abstract as async await break case catch class const continue def default defer del do elif ' +
    'else enum except export extends false final finally fn for from func function go if impl implements import in ' +
    'instanceof interface is lambda let loop match mod module mut new nil none not null of or package pass private ' +
    'protected pub public raise readonly return self static struct super switch this throw throws trait true try type ' +
    'typeof undefined use var void where while with yield and select insert update delete create table values into ' +
    'join left right inner on group by order limit having distinct echo fi then esac done local').split(' '));
  const HASH_COMMENT = new Set(['py', 'python', 'sh', 'bash', 'shell', 'zsh', 'ps1', 'powershell', 'rb', 'ruby',
    'yaml', 'yml', 'toml', 'r', 'perl', 'dockerfile', 'makefile', 'ini', 'conf']);
  const NO_HIGHLIGHT = new Set(['text', 'txt', 'plain', 'plaintext', 'markdown', 'md', 'output', 'log']);

  function highlight(code, lang) {
    if (NO_HIGHLIGHT.has(lang) || code.length > 200000) return [{type: 'plain', text: code}];
    const hash = HASH_COMMENT.has(lang);
    const sql = lang === 'sql';
    const pattern = new RegExp([
      '(\\/\\*[\\s\\S]*?\\*\\/|' + (hash ? '#' : '\\/\\/') + '[^\\n]*' + (sql ? '|--[^\\n]*' : '') + ')',
      '("(?:[^"\\\\\\n]|\\\\.)*"|\'(?:[^\'\\\\\\n]|\\\\.)*\'|`(?:[^`\\\\]|\\\\.)*`)',
      '(\\b(?:0x[\\da-fA-F]+|\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?)\\b)',
      '([A-Za-z_$][\\w$]*)(?=\\s*\\()',
      '([A-Za-z_$][\\w$]*)'
    ].join('|'), 'g');
    const out = [];
    let last = 0;
    for (const match of code.matchAll(pattern)) {
      if (match.index > last) out.push({type: 'plain', text: code.slice(last, match.index)});
      const [text, comment, string, number, call, word] = match;
      const type = comment ? 'comment' : string ? 'string' : number ? 'number'
        : call ? (KEYWORDS.has(call) ? 'keyword' : 'function')
          : word && (KEYWORDS.has(word) || (sql && KEYWORDS.has(word.toLowerCase()))) ? 'keyword' : 'plain';
      out.push({type, text});
      last = match.index + text.length;
    }
    if (last < code.length) out.push({type: 'plain', text: code.slice(last)});
    return out;
  }

  function renderInline(tokens, doc) {
    const fragment = doc.createDocumentFragment();
    for (const token of tokens) {
      if (token.type === 'text') fragment.append(doc.createTextNode(token.text));
      else if (token.type === 'break') fragment.append(doc.createElement('br'));
      else if (token.type === 'code') {
        const code = doc.createElement('code');
        code.textContent = token.text;
        fragment.append(code);
      } else if (token.type === 'link') {
        const link = doc.createElement('a');
        link.href = token.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.title = token.href;
        link.append(renderInline(token.children, doc));
        fragment.append(link);
      } else {
        const element = doc.createElement(token.type);
        element.append(renderInline(token.children, doc));
        fragment.append(element);
      }
    }
    return fragment;
  }

  const LANGUAGE_NAMES = {js: 'JavaScript', javascript: 'JavaScript', ts: 'TypeScript', typescript: 'TypeScript',
    py: 'Python', python: 'Python', sh: 'Shell', bash: 'Bash', ps1: 'PowerShell', powershell: 'PowerShell',
    json: 'JSON', html: 'HTML', css: 'CSS', sql: 'SQL', go: 'Go', rs: 'Rust', rust: 'Rust', java: 'Java',
    cs: 'C#', csharp: 'C#', cpp: 'C++', c: 'C', rb: 'Ruby', yaml: 'YAML', yml: 'YAML', md: 'Markdown',
    jsx: 'JSX', tsx: 'TSX', php: 'PHP', swift: 'Swift', kotlin: 'Kotlin', svg: 'SVG', xml: 'XML'};

  function renderBlocks(blocks, doc, options = {}) {
    const fragment = doc.createDocumentFragment();
    for (const block of blocks) {
      if (block.type === 'paragraph') {
        const paragraph = doc.createElement('p');
        paragraph.append(renderInline(block.children, doc));
        fragment.append(paragraph);
      } else if (block.type === 'heading') {
        const heading = doc.createElement(`h${Math.min(block.level + 1, 6)}`);
        heading.append(renderInline(block.children, doc));
        fragment.append(heading);
      } else if (block.type === 'rule') fragment.append(doc.createElement('hr'));
      else if (block.type === 'quote') {
        const quote = doc.createElement('blockquote');
        quote.append(renderBlocks(block.children, doc, options));
        fragment.append(quote);
      } else if (block.type === 'list') {
        const list = doc.createElement(block.ordered ? 'ol' : 'ul');
        if (block.ordered && block.start !== 1) list.start = block.start;
        if (block.tight) list.className = 'tight';
        for (const item of block.items) {
          const element = doc.createElement('li');
          if (item.checked !== null) {
            element.className = 'task';
            const box = doc.createElement('input');
            box.type = 'checkbox';
            box.checked = item.checked;
            box.disabled = true;
            box.setAttribute('aria-label', item.checked ? 'Done' : 'Not done');
            element.append(box);
          }
          element.append(renderBlocks(item.children, doc, options));
          list.append(element);
        }
        fragment.append(list);
      } else if (block.type === 'table') {
        const wrap = doc.createElement('div');
        wrap.className = 'md-table';
        const table = doc.createElement('table');
        const head = doc.createElement('thead');
        const headRow = doc.createElement('tr');
        block.header.forEach((cell, index) => {
          const th = doc.createElement('th');
          if (block.align[index]) th.style.textAlign = block.align[index];
          th.append(renderInline(cell, doc));
          headRow.append(th);
        });
        head.append(headRow);
        const body = doc.createElement('tbody');
        for (const row of block.rows) {
          const tr = doc.createElement('tr');
          row.forEach((cell, index) => {
            const td = doc.createElement('td');
            if (block.align[index]) td.style.textAlign = block.align[index];
            td.append(renderInline(cell, doc));
            tr.append(td);
          });
          body.append(tr);
        }
        table.append(head, body);
        wrap.append(table);
        fragment.append(wrap);
      } else if (block.type === 'code') {
        const figure = doc.createElement('figure');
        figure.className = 'code-block';
        const bar = doc.createElement('figcaption');
        const label = doc.createElement('span');
        label.textContent = LANGUAGE_NAMES[block.lang] || block.lang || 'Code';
        const copy = doc.createElement('button');
        copy.type = 'button';
        copy.className = 'code-copy';
        copy.textContent = 'Copy';
        copy.dataset.copyCode = '';
        bar.append(label, copy);
        const pre = doc.createElement('pre');
        const code = doc.createElement('code');
        for (const token of highlight(block.text, block.lang)) {
          if (token.type === 'plain') code.append(doc.createTextNode(token.text));
          else {
            const span = doc.createElement('span');
            span.className = `tok-${token.type}`;
            span.textContent = token.text;
            code.append(span);
          }
        }
        pre.append(code);
        figure.append(bar, pre);
        fragment.append(figure);
      }
    }
    return fragment;
  }

  function render(text, doc = root.document) {
    return renderBlocks(parseBlocks(text), doc);
  }

  const api = {parseBlocks, parseInline, highlight, render};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.OrbitMarkdown = api;
})(typeof window !== 'undefined' ? window : globalThis);

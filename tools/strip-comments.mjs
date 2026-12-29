import fs from 'node:fs';

const KEYWORDS_BEFORE_EXPR = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);

export function findComments(src) {
  const out = [];
  const braces = [];
  let i = 0;
  let prev = '';
  let prevWord = '';
  const n = src.length;
  const regexAllowed = () => {
    if (!prev) return true;
    if (prev === 'word') return KEYWORDS_BEFORE_EXPR.has(prevWord);
    if (prev === 'num' || prev === 'str' || prev === 'regex' || prev === ')' || prev === ']' || prev === '}') return false;
    return true;
  };
  const skipString = (q) => {
    i++;
    while (i < n && src[i] !== q) i += src[i] === '\\' ? 2 : 1;
    i++;
  };
  const skipTemplate = () => {
    i++;
    while (i < n) {
      if (src[i] === '\\') { i += 2; continue; }
      if (src[i] === '`') { i++; return false; }
      if (src[i] === '$' && src[i + 1] === '{') { i += 2; braces.push('t'); return true; }
      i++;
    }
    return false;
  };
  if (src.startsWith('#!')) i = src.indexOf('\n');
  while (i >= 0 && i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') {
      const e = src.indexOf('\n', i);
      out.push([i, e < 0 ? n : e]);
      i = e < 0 ? n : e;
    } else if (c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2);
      if (e < 0) throw new Error('unterminated comment');
      out.push([i, e + 2]);
      i = e + 2;
    } else if (c === '"' || c === "'") {
      skipString(c);
      prev = 'str';
    } else if (c === '`') {
      skipTemplate();
      prev = 'str';
    } else if (c === '/' && regexAllowed()) {
      i++;
      let cls = false;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '[') cls = true;
        else if (src[i] === ']') cls = false;
        else if (src[i] === '/' && !cls) break;
        else if (src[i] === '\n') throw new Error('unterminated regex');
        i++;
      }
      i++;
      while (i < n && /[a-z]/i.test(src[i])) i++;
      prev = 'regex';
    } else if (c === '{') {
      braces.push('b');
      prev = '{';
      i++;
    } else if (c === '}') {
      const top = braces.pop();
      if (top === 't') {
        skipTemplate();
        prev = 'str';
      } else {
        prev = '}';
        i++;
      }
    } else if (/[A-Za-z_$\u0080-\uffff]/.test(c)) {
      let j = i;
      while (j < n && /[\w$\u0080-\uffff]/.test(src[j])) j++;
      prevWord = src.slice(i, j);
      prev = 'word';
      i = j;
    } else if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      let j = i;
      while (j < n && /[\w.]/.test(src[j])) j++;
      prev = 'num';
      i = j;
    } else if (/\s/.test(c)) {
      i++;
    } else {
      prev = c;
      i++;
    }
  }
  return out;
}

export function stripComments(src, { keep = () => false } = {}) {
  let s = src;
  const list = findComments(src).filter(([a, b]) => !keep(src.slice(a, b))).sort((x, y) => y[0] - x[0]);
  for (const [start, end] of list) {
    const lineStart = s.lastIndexOf('\n', start - 1) + 1;
    let lineEnd = s.indexOf('\n', end);
    if (lineEnd < 0) lineEnd = s.length;
    const before = s.slice(lineStart, start);
    const after = s.slice(end, lineEnd);
    const text = s.slice(start, end);
    if (!before.trim() && !after.trim()) {
      let to = Math.min(s.length, lineEnd + 1);
      const prevEnd = lineStart - 1;
      const prevLine = prevEnd >= 0 ? s.slice(s.lastIndexOf('\n', prevEnd - 1) + 1, prevEnd) : null;
      const nextEnd = s.indexOf('\n', to);
      const nextLine = s.slice(to, nextEnd < 0 ? s.length : nextEnd);
      const nextBlank = to < s.length && !nextLine.trim();
      if (nextBlank && (prevLine === null || !prevLine.trim() || /[{[(]\s*$/.test(prevLine))) to = nextEnd < 0 ? s.length : nextEnd + 1;
      s = s.slice(0, lineStart) + s.slice(to);
    } else if (before.trim() && !after.trim()) {
      s = s.slice(0, lineStart + before.replace(/[ \t]+$/, '').length) + s.slice(end);
    } else if (!before.trim() && after.trim()) {
      s = s.slice(0, start) + s.slice(end + (after.length - after.replace(/^[ \t]+/, '').length));
    } else if (text.startsWith('/*') && text.includes('\n')) {
      s = s.slice(0, start) + '\n' + s.slice(end);
    } else {
      const spaceBefore = /[ \t]$/.test(before), spaceAfter = /^[ \t]/.test(after);
      if (/\{[ \t]*$/.test(before) && /^[ \t]*\}/.test(after)) s = s.slice(0, lineStart + before.replace(/[ \t]+$/, '').length) + s.slice(end).replace(/^[ \t]+/, '');
      else if (spaceBefore && spaceAfter) s = s.slice(0, start) + s.slice(end).replace(/^[ \t]+/, '');
      else if (!spaceBefore && !spaceAfter) s = s.slice(0, start) + ' ' + s.slice(end);
      else s = s.slice(0, start) + s.slice(end);
    }
  }
  const shebang = s.startsWith('#!') ? s.slice(0, s.indexOf('\n') + 1) : '';
  return shebang + s.slice(shebang.length).replace(/^\s*\n/, '').replace(/\s*$/, '\n');
}

if (process.argv[1] && process.argv[1].endsWith('strip-comments.mjs')) {
  for (const f of process.argv.slice(2)) {
    const src = fs.readFileSync(f, 'utf8');
    const out = stripComments(src, { keep: (t) => t.startsWith('/*!') });
    if (out !== src) fs.writeFileSync(f, out);
  }
}

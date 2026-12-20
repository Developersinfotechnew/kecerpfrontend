const fs = require('fs');
const s = fs.readFileSync('src/components/RecordForm.tsx', 'utf8');
const lines = s.split('\n');

// Walk every char, track string state, report potential regex starts outside strings
let inStr = false, strCh = '', inComment = false, inMulti = false;
let templateDepth = 0;
let parenDepth = 0, braceDepth = 0;

for (let i = 0; i < lines.length; i++) {
  const line = lines[i];
  for (let j = 0; j < line.length; j++) {
    const ch = line[j];
    if (inMulti) {
      if (ch === '*' && line[j+1] === '/') { inMulti = false; j++; }
      continue;
    }
    if (inComment) { if (ch === '\n') inComment = false; continue; }
    if (inStr) {
      if (ch === '\\') { j++; continue; }
      if (ch === strCh) { inStr = false; strCh = ''; }
      continue;
    }
    if (ch === '/' && line[j+1] === '*') { inMulti = true; j++; continue; }
    if (ch === '/' && line[j+1] === '/') { inComment = true; j++; continue; }
    if (ch === "'" || ch === '"') { inStr = true; strCh = ch; continue; }
    if (ch === '`') { templateDepth = (templateDepth + 1) % 2; continue; }
    if (!inStr && !inComment && !inMulti && templateDepth === 0) {
      if (ch === '(') parenDepth++;
      else if (ch === ')') parenDepth--;
      else if (ch === '{') braceDepth++;
      else if (ch === '}') braceDepth--;
    }
  }
}
console.log('parenDepth='+parenDepth+' braceDepth='+braceDepth+' inStr='+inStr+' inMulti='+inMulti);

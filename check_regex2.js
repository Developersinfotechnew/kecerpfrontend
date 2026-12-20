const fs=require('fs');
const s=fs.readFileSync('src/components/RecordForm.tsx','utf8');
const lines=s.split('\n');
const nonRegexPreceders=new Set(['=',':','.',',','(','{','[','!','+','&','-','|','~','*','/','?',';']);

function isRegexContext(code,slashPos){
  // find previous non-whitespace char
  for(let i=slashPos-1;i>=0;i--){
    const ch=code[i];
    if(ch!==' ' && ch!=='\t'){
      if(nonRegexPreceders.has(ch)) return false;
      // If preceded by identifier char or closing ),],}, it's likely a regex start
      if(/[a-zA-Z0-9_$'")\]}]/.test(ch)) return true;
      // keywords that precede regex: return, case, typeof, delete, in, instanceof, void, throw, new, yield, await, of
      return true;
    }
  }
  // start of expression - could be regex
  return true;
}

for(let i=0;i<lines.length;i++){
  const line=lines[i];
  if(!line.includes('/')) continue;
  // remove comments
  let code=line.replace(/\/\/.*$/,'');
  if(code.includes('/*')) continue;
  // remove strings
  code=code.replace(/'[^'\\]*(?:\\.[^'\\]*)*'/g,'S');
  code=code.replace(/"[^"\\]*(?:\\.[^"\\]*)*"/g,'D');
  code=code.replace(/`[^`]*(?:\\.[^`\\]*)*`/g,'T');
  const matches=[...code.matchAll(/\//g)];
  if(matches.length%2===1){
    for(const m of matches){
      if(isRegexContext(code,m.index)){
        console.log((i+1)+': '+line);
        break;
      }
    }
  }
}

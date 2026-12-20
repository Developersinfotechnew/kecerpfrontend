const fs=require('fs');
const s=fs.readFileSync('src/components/RecordForm.tsx','utf8');
const lines=s.split('\n');

// find lines that could start a regex literal in code context
// heuristic: contains / not preceded by =/:/, not //, not /*, not in string
for(let i=0;i<lines.length;i++){
  const line=lines[i];
  if(!line.includes('/')) continue;
  const parts=line.split('//');
  const code=parts[0];
  if(code.includes('/*')) continue;
  // remove string contents
  const cleaned=code.replace(/'[^']*(?:\\.|[^'\\])*'/g,'S')
                    .replace(/"[^"]*(?:\\.|[^"\\])*"/g,'D')
                    .replace(/`[^`]*(?:\\.|[^`\\])*`/g,'T');
  const slashes=[...cleaned.matchAll(/\//g)];
  if(slashes.length%2===1){
    console.log((i+1)+': '+line);
  }
}

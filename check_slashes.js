const fs=require('fs');
const s=fs.readFileSync('src/components/RecordForm.tsx','utf8');
const start=1500,end=1850;
const lines=s.split('\n');
for(let i=start;i<end;i++){
  let line=lines[i];
  line=line.replace(/\/\/.*/,'');
  line=line.replace(/'[^'\\]*(\\.[^'\\]*)*'/g,"''");
  line=line.replace(/"[^"\\]*(\\.[^"\\]*)*"/g,'""');
  line=line.replace(/`[^`\\]*(\\.[^`\\]*)*`/g,'``');
  const matches=[...line.matchAll(/\//g)];
  if(matches.length%2===1){
    console.log((i+1)+': '+lines[i]);
  }
}

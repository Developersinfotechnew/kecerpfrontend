const fs=require('fs');
const s=fs.readFileSync('src/components/RecordForm.tsx','utf8');
const start=1677,end=1845;
const lines=s.split('\n');
for(let i=start;i<end;i++){
  const line=lines[i];
  const withoutComments=line.replace(/\/\/.*$/,'');
  const noStrings=withoutComments.replace(/'[^'\\]*(\\.[^'\\]*)*'/g,"''")
                                  .replace(/"[^"\\]*(\\.[^"\\]*)*"/g,'""');
  const matches=[...noStrings.matchAll(/\//g)];
  if(matches.length>0){
    console.log((i+1)+' slashes='+matches.length+' | '+noStrings.trim().slice(0,100));
  }
}

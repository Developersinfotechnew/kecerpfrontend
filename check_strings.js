const fs=require('fs');
const s=fs.readFileSync('src/components/RecordForm.tsx','utf8');
const lines=s.split('\n');
let inStr=false,strChar='',inRegex=false,inComment=false,inMulti=false;
let templateDepth=0;
for(let i=0;i<lines.length;i++){
  const line=lines[i];
  for(let j=0;j<line.length;j++){
    const ch=line[j];
    if(inMulti){
      if(ch==='*' && line[j+1]==='/'){
        inMulti=false;
        j++;
      }
      continue;
    }
    if(inComment){
      if(ch==='\n') inComment=false;
      continue;
    }
    if(inStr){
      if(ch==='\\'){j++;continue;}
      if(ch===strChar){inStr=false;strChar='';}
      continue;
    }
    if(ch==='/' && line[j+1]==='*'){
      inMulti=true;
      j++;
      continue;
    }
    if(ch==='/' && line[j+1]==='/'){
      inComment=true;
      j++;
      continue;
    }
    if(ch==="'") {
      inStr=true;strChar=ch;
      continue;
    }
    if(ch==='"'){
      inStr=true;strChar=ch;
      continue;
    }
    if(ch==='`'){
      templateDepth=(templateDepth+1)%2;
      continue;
    }
  }
}
console.log('templateDepth='+templateDepth+', inStr='+inStr+', inMulti='+inMulti);

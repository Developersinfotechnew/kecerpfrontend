const fs=require('fs');
const s=fs.readFileSync('src/components/RecordForm.tsx','utf8');
const lines=s.split('\n');
for(let i=0;i<lines.length;i++){
  const line=lines[i].trim();
  if(!line || line.startsWith('//') || line.startsWith('*') || line.startsWith('/*') || line.startsWith('*/')) continue;
  const sq=(line.match(/'/g)||[]).length;
  const dq=(line.match(/"/g)||[]).length;
  const bt=(line.match(/`/g)||[]).length;
  const sl=(line.match(/\//g)||[]).length;
  if(sq%2===1){
    console.log((i+1)+' ODD_SQ: '+line.slice(0,100));
  }
  if(dq%2===1){
    console.log((i+1)+' ODD_DQ: '+line.slice(0,100));
  }
  if(bt%2===1){
    console.log((i+1)+' ODD_BT: '+line.slice(0,100));
  }
  if(sl%2===1){
    console.log((i+1)+' ODD_SL: '+line.slice(0,100));
  }
}

const fs=require('fs');
const s=fs.readFileSync('src/components/RecordForm.tsx','utf8');
const lines=s.split('\n');
for(let i=0;i<lines.length;i++){
  const line=lines[i];
  // Check for lines that end mid-template-literal
  const backticks=(line.match(/`/g)||[]).length;
  if(backticks%2===1){
    console.log((i+1)+': ODD BACKTICKS: '+JSON.stringify(line));
  }
  // Check for lines ending with unclosed single/double quote
  const single=(line.match(/'/g)||[]).length;
  const dbl=(line.match(/"/g)||[]).length;
  if(single%2===1 && !line.trim().startsWith('//') && !line.trim().startsWith('*')){
    console.log((i+1)+': ODD SINGLE QUOTES: '+line.trim().slice(0,100));
  }
  if(dbl%2===1 && !line.trim().startsWith('//') && !line.trim().startsWith('*')){
    console.log((i+1)+': ODD DOUBLE QUOTES: '+line.trim().slice(0,100));
  }
}

const fs=require('fs');
const s=fs.readFileSync('src/components/RecordForm.tsx','utf8');
const lines=s.split('\n');
let off=0;
for(let i=0;i<1839;i++) off+=lines[i].length+1;
const seg=s.slice(off,off+200);
const buf=Buffer.from(seg);
for(let i=0;i<buf.length;i++){
  const ch=buf[i];
  if(ch<32 && ch!==9 && ch!==10){
    process.stdout.write('\\x'+ch.toString(16).padStart(2,'0'));
  } else {
    process.stdout.write(String.fromCharCode(ch));
  }
}
process.stdout.write('\n');

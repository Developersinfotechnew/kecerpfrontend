import fs from 'fs';
import { parseXlsxSheets } from './src/lib/xlsx-parse.js';

const f = 'C:/Users/welcome/Downloads/L1 (Overall) & L2 Project Schedule CBG Park 02B.xlsx';
parseXlsxSheets(fs.readFileSync(f)).then(r => {
  console.log('Sheets:', r.sheets.map(s => s.name));
  r.sheets.forEach(s => {
    console.log('\n==', s.name, '== cols:', s.grid[0]?.join('|'));
    s.grid.slice(1, 20).forEach((row, i) => console.log(i, row.join('|')));
    console.log('... total rows:', s.grid.length);
  });
}).catch(e => console.error(e));

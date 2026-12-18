import {test} from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/scan.js';

async function scan(t, responses, retry=false) {
  const key = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'mock';
  t.after(()=>{ if (key===undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY=key; });
  const requests=[];
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    requests.push({url,body:JSON.parse(opts.body)});
    const value = responses[Math.min(requests.length-1,responses.length-1)];
    return Response.json({candidates:[{content:{parts:[{text:JSON.stringify(value)}]}}]});
  });
  const body={mediaType:'image/jpeg',base64:'AAAA',details:['BBBB','CCCC'],retry};
  const result=await handler({method:'POST',body},{status(n){assert.equal(n,200);return this},json(data){return data}});
  return {result,requests};
}
const row={name:'Bánh',unit:'hộp',qty:3,price:'12.500',amount:'37.500'};
const invoice={date:'17/11/2026',items:[row],invoiceTotal:'37.500 đ'};
test('one full image and two detail views, VND numbers',async t=>{
  const {requests,result}=await scan(t,[invoice]);
  assert.equal(requests.length,1);
  assert.equal(requests[0].body.contents[0].parts.length,4);
  assert.equal(result.data.items[0].price,12500);
  assert.deepEqual(result.warnings,[]);
});
test('prefer reconciled reread over a duplicate row',async t=>{
  const {result,requests}=await scan(t,[{...invoice,items:[row,row]},invoice]);
  assert.equal(requests.length,2);
  assert.equal(result.data.items.length,1);
});
test('do not invent a missing quantity',async t=>{
  const {result}=await scan(t,[{...invoice,items:[{...row,qty:null,amount:null}]}]);
  assert.equal(result.data.items[0].qty,null);
  assert.ok(result.warnings.length);
});
test('flag inferred prices, unclear text, invalid dates and mismatch',async t=>{
  const {result}=await scan(t,[{...invoice,date:'31/11/26',invoiceTotal:1000,items:[{...row,price:null,uncertain:true}]}]);
  assert.equal(result.data.items[0].price,12500);
  assert.equal(result.warnings.length,4);
});
test('wrong product is flagged even when written amounts sum correctly',async t=>{
  const {result}=await scan(t,[{...invoice,items:[{...row,qty:2}]}]);
  assert.equal(result.data.items[0].qty,2);
  assert.ok(result.warnings.some(s=>s.includes('Dòng 1')));
});
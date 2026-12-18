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
test('full image first, VND numbers',async t=>{
  const {requests,result}=await scan(t,[invoice]);
  assert.equal(requests.length,1);
  assert.equal(requests[0].body.contents[0].parts.length,2);
  assert.equal(result.data.items[0].price,12500);
  assert.deepEqual(result.warnings,[]);
});
test('prefer reconciled reread over a duplicate row',async t=>{
  const {result,requests}=await scan(t,[{...invoice,items:[row,row]},invoice]);
  assert.equal(requests.length,2);
  assert.equal(requests[1].body.contents[0].parts.length,4);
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
test('compact rows preserve totals, uncertainty, date and duplicated names',async t=>{
  const r=['Sữa','Thùng',2,5000,10000,false];
  const {result,requests}=await scan(t,[{...invoice,items:[r,[...r.slice(0,5),true]],invoiceTotal:20000}]);
  assert.equal(requests.length,1);
  assert.equal(result.data.items[1].amount,10000);
  assert.equal(result.warnings.length,1);
  assert.equal(requests[0].body.generationConfig.thinkingConfig.thinkingLevel,'minimal');
});
test('malformed compact result cannot drop a line silently',async t=>{
  const {result,requests}=await scan(t,[{...invoice,items:[row,['bad']]},invoice]);
  assert.equal(requests.length,2);
  assert.equal(result.data.items.length,1);
});
test('manual reread sends both crops',async t=>{
  const {requests}=await scan(t,[invoice],true);
  assert.equal(requests[0].body.contents[0].parts.length,4);
});

async function fakeService(t, fetcher) {
  const key = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY='mock';
  t.after(()=>{ if (key===undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY=key; });
  const {default:isolated}=await import('../api/scan.js?case='+encodeURIComponent(t.name));
  t.mock.method(globalThis,'fetch',fetcher);
  return async (body={})=>{
    const reply={status(n){this.code=n;return this},setHeader(k,v){this[k]=v},json(data){this.body=data}};
    await isolated({method:'POST',body:{mediaType:'image/jpeg',base64:'AAAA',...body}},reply);
    return reply;
  };
}
const success=()=>Response.json({candidates:[{content:{parts:[{text:JSON.stringify(invoice)}]}}]});
test('busy model gets a cooldown and an independent fallback handles later requests',async t=>{
  const calls=[];
  const invoke=await fakeService(t,async url=>{
    calls.push(url);
    return calls.length===1?new Response('overload',{status:503}):success();
  });
  assert.equal((await invoke()).code,200);
  assert.equal((await invoke()).code,200);
  assert.equal(calls.length,3);
  assert.notEqual(calls[0],calls[1]);
  assert.equal(calls[1],calls[2]);
});
test('429 Retry-After prevents retry storm on a warm worker',async t=>{
  let count=0;
  const invoke=await fakeService(t,async ()=>{
    count++;
    return Response.json({}, {status:429,headers:{'retry-after':'60'}});
  });
  const first=await invoke();
  assert.equal(first.code,429);
  assert.equal(first['Retry-After'],'60');
  assert.equal((await invoke()).body.temporary,true);
  assert.equal(count,3);
});
test('a recovery request only makes one call',async t=>{
  let count=0;
  const invoke=await fakeService(t,async ()=>{count++; throw Error('offline')});
  assert.equal((await invoke({recovery:true})).code,503);
  assert.equal(count,1);
});
test('do not retry permanent credential errors',async t=>{
  let count=0;
  const invoke=await fakeService(t,async ()=>{count++;return Response.json({},{status:403})});
  assert.equal((await invoke()).body.stopBatch,true);
  assert.equal(count,1);
});
test('keep the first readable result when verification is unavailable',async t=>{
  let count=0;
  const invoke=await fakeService(t,async ()=>++count===1?
    Response.json({candidates:[{content:{parts:[{text:JSON.stringify({...invoice,invoiceTotal:38000})}]}}]}):
    Response.json({},{status:503}));
  const result=await invoke();
  assert.equal(result.code,200);
  assert.equal(result.body.data.invoiceTotal,38000);
  assert.ok(result.body.warnings.length);
});


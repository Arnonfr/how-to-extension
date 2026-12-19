const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {webcrypto:crypto}=require('node:crypto');
const src=fs.readFileSync('background.js','utf8');
const url='https://recipes.example.org/cake';
function fixture(status=200){
  const rows=new Map(),calls=[];
  let owner='a';
  const table={from(){return new Query();}};
  class Query {
    filters={}; type='select';
    select(){return this;}
    eq(k,v){this.filters[k]=v;return this;}
    upsert(row){assert.equal(owner,row.user_id);const key=row.user_id+':'+row.recipe_id;if(!rows.has(key))rows.set(key,row);calls.push('save');return {error:null};}
    update(args){this.type='update';this.args=args;return this;}
    async run(){const found=[...rows].filter(([,r])=>Object.entries(this.filters).every(([k,v])=>(k==='recipe'?JSON.stringify(r[k]):r[k])===v));if(this.type==='update') {assert.equal(this.filters.user_id,owner);for(const [key,r] of found) rows.set(key,{...r,...this.args});calls.push('upgrade');return {data:found.length?{...found[0][1],...this.args}:null};}return {data:found.map(([,r])=>r)};}
    then(f,r){return this.run().then(f,r);}
    async maybeSingle(){const r=await this.run();return {data:Array.isArray(r.data)?r.data[0]??null:r.data};}
  }
  table.auth={getSession:async()=>({data:{session:{user:{id:owner,email:'person@example.org'},access_token:'test-only'}}})};
  const globals={importScripts(){},supabase:{createClient:()=>table},chrome:{runtime:{onMessage:{addListener(){}}}},crypto,TextEncoder,URL,AbortController,setTimeout,clearTimeout,fetch:async()=>{
    calls.push('extract');assert.equal(rows.size,1);assert.equal([...rows.values()][0].recipe.linkOnly,true);
    if(status===401)owner='b';
    return {status,ok:status===200,json:async()=>status===200?{recipe:{id:'extract-id',title:'Cake',chapters:[{}]}}:{error:'Blocked'}};
  }};
  return {rows,calls,save:vm.runInNewContext(src+'\nsaveOnce;',globals)};
}
test('blocked source leaves the original link saved; no fallback fetch',async()=>{
  const h=fixture(422); const r=await h.save(url);assert.equal(r.saved.linkOnly,true);assert.equal(r.extractionFailed,true);assert.deepEqual(h.calls,['save','extract']);
});
test('success upgrades a single private row and shared canonical URL retains identity',async()=>{
  const h=fixture();const one=await h.save(url+'?utm_source=test');const two=await h.save(url+'#share');assert.match(one.saved.id,/^link:[0-9a-f]{64}$/);assert.equal(two.saved.id,one.saved.id);assert.equal(two.duplicate,true);assert.equal(h.rows.size,1);assert.deepEqual(h.calls,['save','extract','upgrade']);
});
test('an account change during extraction does not expose the original account link',async()=>{
  const h=fixture(401);const r=await h.save(url);assert.equal(r.error,'auth');assert.equal(r.saved,undefined);assert.equal([...h.rows.values()][0].user_id,'a');
});

'use strict';
// node test/interop/test.cjs <GOROOT> <interop.wasm>
const path=require('node:path'),fs=require('node:fs'),{Duplex}=require('node:stream');
const {identity,connectPE,wire,Protocol}=require('../../node/link.cjs');
const assert=require('node:assert/strict');
const [root,binary]=process.argv.slice(2);
globalThis.fs=fs;
require(path.resolve(root,'lib/wasm/wasm_exec.js'));
const go=new Go();
go.exit=code=>{process.exitCode=code};
const bridge=new Duplex({
  read(){},
  write(chunk,enc,cb){setImmediate(()=>globalThis.toGo(chunk,cb))}
});
globalThis.toNode=b=>{setImmediate(()=>bridge.push(Buffer.from(b)))};
const id=identity(), mode=process.argv[4]||'accept';
globalThis.mustReject=mode!=='accept';
let compared=false,reported=false,hostOK=false;
const deadline=setTimeout(()=>{throw Error('SSH interop timed out')},16000);
globalThis.verifyOperator=code=>{assert.equal(code,id.code);compared=true;return mode!=='wrongA'};
globalThis.beginSSH=hostCode=>setImmediate(()=>{
  connectPE(bridge,mode==='wrongB'?'INVALID':hostCode,id,()=>{hostOK=true},ch=>{
    if(globalThis.mustReject)process.exit(1);
    const send=wire(ch,r=>{
      if(r.Protocol===Protocol&&r.Environment==='interop-test'){send({Op:'ping'});return}
      assert.equal(r.Op,'ping');assert.equal(r.OK,true);reported=true;send({Op:'finish'});
    },()=>{});
  },message=>{
    if(mode==='wrongB'&&!hostOK&&!compared&&message.includes('B 码')){console.log('Rejected wrong host');process.exit(0)}
    if(!reported&&!globalThis.mustReject){console.error(message);process.exit(1)}
  });
});
(async()=>{
  const {instance}=await WebAssembly.instantiate(fs.readFileSync(binary),go.importObject);
  await go.run(instance);
  clearTimeout(deadline);
  assert.ok(compared&&hostOK&&reported===!globalThis.mustReject);process.exit(process.exitCode||0);
})().catch(e=>{console.error(e.message);process.exit(1)});

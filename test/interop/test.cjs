'use strict';
// node test/interop/test.cjs <GOROOT> <interop.wasm>
const tls=require('node:tls'),path=require('node:path'),fs=require('node:fs'),{Duplex}=require('node:stream');
const {identity,codes,wire,Protocol}=require('../../node/link.cjs');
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
const socket=new tls.TLSSocket(bridge,{isServer:true,secureContext:tls.createSecureContext(identity())});
let compared=false,reported=false;
globalThis.matches=(a,b)=>{
  assert.deepEqual(codes(socket),[a,b]);compared=true;return true;
};
const send=wire(socket,r=>{
  if(r.Protocol===Protocol&&r.Demo){send(r);send({Op:'boot'});return}
  assert.equal(r.Summary,'虚拟报告');assert.equal(r.Op,'boot');assert.ok(r.OK);
  reported=true;send({Op:'ping'});
},()=>{});
(async()=>{
  const {instance}=await WebAssembly.instantiate(fs.readFileSync(binary),go.importObject);
  await go.run(instance);
  assert.ok(compared&&reported);socket.destroy();
  // Discard remaining Go deadline timers once the test process has exited.
  process.exit(process.exitCode||0);
})().catch(e=>{console.error(e.message);process.exit(1)});

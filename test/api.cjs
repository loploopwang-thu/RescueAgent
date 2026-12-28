'use strict';
const assert=require('node:assert/strict');
const http=require('node:http');
const {allowed}=require('../node/link.cjs');
const {endpoint,ask,promptData,parsePlan}=require('../node/model.cjs');
assert.deepEqual(parsePlan('["space","logs","space"]'),['space','logs']);
assert.deepEqual(parsePlan('["sources"]'),['sources']);
for(const input of ['["repair"]','"logs"','["shell"]','["logs", "boot"]','["sources",{}]','invalid']){
  assert.throws(()=>parsePlan(input));
}
const config={Model:'interoperability-test',Protocol:'chat',Key:'automated-test-no-credentials'};
function url(URL,Protocol){return endpoint({...config,URL,Protocol})}
assert.equal(url('https://example.org/api/paas/v4/','chat'),'https://example.org/api/paas/v4/chat/completions');
assert.equal(url('https://example.org/v1/messages','messages'),'https://example.org/v1/messages');
assert.equal(url('http://127.0.0.1:8080','responses'),'http://127.0.0.1:8080/v1/responses');
for(const invalid of ['https://example.org/v1/messages','https://example.org/v1?k=test','https://user:pass@example.org','http://192.168.2.3','http://example.org'])assert.throws(()=>url(invalid,'chat'));
assert.equal(allowed('192.168.0.10'),true);
assert.equal(allowed('172.32.0.1'),false);
assert.equal(allowed('0.0.0.0'),false);
const data=promptData('启动失败',[{Op:'boot',Ticket:'private',Facts:['public']},{Op:'repair',Facts:['private']}]);
assert(!data.includes('private')&&data.includes('public'));
const main=async()=>{
  let redirected=false;
  const server=http.createServer((req,res)=>{
    if(req.url==='/redirected')redirected=true;
    res.writeHead(307,{Location:'/redirected'});res.end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    await assert.rejects(ask({...config,URL:'http://127.0.0.1:'+server.address().port},'',''),/307/);
    assert.equal(redirected,false);
    console.log('OK: 3 endpoints, host restrictions, no redirect, prompt minimization');
  }finally{server.close()}
};
main().catch(e=>{console.error(e);process.exitCode=1});

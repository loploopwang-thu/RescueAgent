const {spawn}=require('child_process'),path=require('path'),http=require('http'),assert=require('node:assert');
const {chromium}=require('playwright');
const testHome=require('node:fs').mkdtempSync(path.join(require('node:os').tmpdir(),'rescue-e2e-'));
const pause=ms=>new Promise(r=>setTimeout(r,ms));
let server,work,pe,browser,page,appLink,modelCount=0,commands=[];
function proc(exe,args){
 const isA=exe==='Start.cmd';
 const dir=path.join(process.env.RESCUE_OUT||path.join(__dirname,'../dist'),isA?'RescueAgent-工作机':'RescueAgent-U盘端');
 const x=spawn(process.env.ComSpec,['/d','/c',isA?'Start.cmd':'Demo.cmd'],{windowsHide:true,stdio:'pipe',cwd:dir,env:{...process.env,RESCUE_NO_BROWSER:'1',LOCALAPPDATA:testHome}});x.txt='';x.stdout.setEncoding('utf8');x.stdout.on('data',b=>x.txt+=b);x.stderr.on('data',b=>console.log('stderr',b.toString().slice(0,200)));x.on('error',console.error);
 return x
}
async function see(x,re){
 for(let i=0;i<180;i++){const m=x.txt.match(re);if(m)return m[1]||true;await pause(90)}
 throw Error('waiting for '+re+' timed out, chars '+x.txt.length)
}
const click=id=>page.locator('#'+id).click();
const waitText=async(id,re)=>page.waitForFunction(([id,re])=>new RegExp(re).test(document.getElementById(id).innerText),[id,re]);
async function startPE(wrong=false){
 await page.selectOption('#ip','127.0.0.1');await click('listen');await waitText('state','等待设备');
 pe=proc('Demo.cmd',['--demo']);pe.stdin.write('\n');
 const b=await see(pe,/B 端配对码[^\n]*?: *([0-9]{8})/);await waitText('state','等待确认');
 const a=(await page.innerText('#code')).trim();assert.equal(a.length,8)
 pe.stdin.write(a+'\n');await page.fill('#peerCode',wrong?(b==='00000000'?'11111111':'00000000'):b);
 await click('pair');
 if(wrong){await waitText('status','不匹配');pe.stdin.end('\n');await pause(120);console.log('wrong code rejected');return}
 await waitText('state','已连接');await see(pe,/配对成功/);console.log('paired')
}
(async()=>{
 work=proc('Start.cmd',['--no-browser']);
 const link=await see(work,/(http:\/\/127\.0\.0\.1:\d+\/#[0-9a-f]+)/)
 appLink=link;const base=new URL(link).origin;
 assert.equal((await fetch(base+'/api',{method:'POST',headers:{'Origin':base},body:'{}'})).status,403);
 server=http.createServer((req,res)=>{
 let body='';req.on('data',b=>body+=b);req.on('end',()=>{
 const msg=JSON.parse(body);const test=body.includes('连接测试');
 assert(!/Ticket|配对码（请|授权凭证|Bearer |offline-fake-key/.test(body));
 const next=body.includes('windows（');const answer=test?'OK':next?'boot':'模型测试通过。BCD 缺失，需用户确认。';
 assert.equal(msg.model,'local-test')
 if(req.url.endsWith('/messages')){assert.equal(req.headers['x-api-key'],'offline-fake-key')}
 else{assert.equal(req.headers.authorization,'Bearer offline-fake-key')}
 modelCount++;commands.push(req.url)
 const json=req.url==='/v1/chat/completions'?{choices:[{message:{content:answer}}]}:req.url==='/v1/messages'?{content:[{text:answer}]}:{output:[{content:[{text:answer}]}]};
 res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(json))
 })
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 browser=await chromium.launch({headless:true,channel:'msedge',args:['--disable-background-networking','--no-first-run']});
 const ctx=await browser.newContext({viewport:{width:1366,height:850}});page=await ctx.newPage();const errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(9000);
 await page.route('**/*',route=>route.request().url().startsWith(base+'/')?route.continue():route.abort());
 await page.goto(link);await waitText('status','内网');await page.screenshot({path:path.join(__dirname,'main.png')});
 await click('navModel');
 await page.fill('#key','offline-fake-key');
 await page.locator('#url').pressSequentially('http://127.0.0.1:'+server.address().port+'/v1');
 await page.fill('#model','local-test');
 assert.equal(await page.inputValue('#key'),'offline-fake-key');
 for (const protocol of ['messages','responses','chat']){
 await page.selectOption('#protocol',protocol);await click('test');await waitText('apiStatus','成功');
 }
 await click('save');await waitText('apiStatus','已保存');
 await page.reload();await waitText('modelBadge','已验证');
 assert.equal(await page.inputValue('#key'),'');
 await startPE(true);await startPE();
 await click('scan');await waitText('results','BCD 缺失');assert.equal(modelCount,3);
 await click('repair');await click('submit');await see(pe,/输入 YES/);pe.stdin.write('NO\n');await waitText('results','拒绝');console.log('refusal verified')
 await click('ai');await click('submit');await waitText('diagnosis','模型测试通过');assert.equal(modelCount,5);
 await page.screenshot({path:path.join(__dirname,'active.png'),fullPage:true});
 await click('repair');await click('submit');await pause(500);pe.stdin.write('YES\n');await waitText('results','已模拟备份');await click('scan');await waitText('results','已恢复');assert(!await page.isVisible('#repairBox'));
 await click('disconnect');await waitText('state','未连接');assert.deepEqual(errors,[]);pe.stdin.end('x\n');await click('exit');await click('submit');await page.waitForFunction(()=>document.body.innerText.includes('工作台已关闭'));console.log('OK: loopback TLS, read-only, mock API, approval, verification, disconnect; requests',commands)
})().catch(async e=>{console.error(String(e.stack).split('http:')[0].slice(0,350));if(page)console.log('ui',(await page.locator('body').innerText({timeout:1000})).slice(0,320));if(pe)console.log('pe',pe.txt.replace(/[0-9]{8}/g,'[masked]').slice(-240));process.exitCode=1}).finally(async()=>{
 if(appLink){const url=new URL(appLink);await fetch(url.origin+'/api',{method:'POST',headers:{Origin:url.origin,Authorization:'Bearer '+url.hash.slice(1)},body:'{"Action":"exit"}'}).catch(()=>{});}if(browser)await browser.close();if(server)server.close();if(pe&&!pe.killed)pe.kill();if(work&&!work.killed)work.kill()
})

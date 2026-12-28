const {spawn}=require('child_process'),path=require('path'),http=require('http'),assert=require('node:assert');
const {chromium}=require('playwright');
const testHome=require('node:fs').mkdtempSync(path.join(require('node:os').tmpdir(),'rescue-e2e-'));
const pause=ms=>new Promise(r=>setTimeout(r,ms));
let server,work,browser,page,appLink,modelCount=0,commands=[];
function proc(){
 const dir=path.join(process.env.RESCUE_OUT||path.join(__dirname,'../dist'),'RescueAgent-工作机');
 const x=spawn(process.env.ComSpec,['/d','/c','Start.cmd'],{windowsHide:true,stdio:'pipe',cwd:dir,env:{...process.env,RESCUE_NO_BROWSER:'1',LOCALAPPDATA:testHome}});
 x.txt='';x.stdout.setEncoding('utf8');x.stdout.on('data',b=>x.txt+=b);
 x.stderr.on('data',b=>console.log('stderr',b.toString().slice(0,180)));x.on('error',console.error);return x
}
async function see(x,re){
 for(let i=0;i<180;i++){const m=x.txt.match(re);if(m)return m[1]||true;await pause(90)}
 throw Error('waiting for '+re+' timed out, chars '+x.txt.length)
}
const click=id=>page.locator('#'+id).click();
const waitText=async(id,re)=>page.waitForFunction(([id,re])=>new RegExp(re).test(document.getElementById(id).innerText),[id,re]);
(async()=>{
 work=proc();
 const link=await see(work,/(http:\/\/127\.0\.0\.1:\d+\/#[0-9a-f]+)/)
 appLink=link;const base=new URL(link).origin;
 assert.equal((await fetch(base+'/api',{method:'POST',headers:{'Origin':base},body:'{}'})).status,403);
 server=http.createServer((req,res)=>{
 let body='';req.on('data',b=>body+=b);req.on('end',()=>{
 const msg=JSON.parse(body);const test=body.includes('连接测试');
 assert(!/Ticket|配对码（请|授权凭证|Bearer |offline-fake-key/.test(body));
 assert(test);const answer='OK';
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
 assert.equal(modelCount,3);
 await page.fill('#ip','127.0.0.1');await page.fill('#peerCode','0'.repeat(16));await click('connect');
 await waitText('err','内网 IPv4');
 assert(await page.isDisabled('#scan'));assert(await page.isDisabled('#ai'));
 assert(!await page.isVisible('#repairBox'));
 await page.fill('#ip','192.168.10.20');await page.fill('#peerCode','bad');await click('connect');
 await waitText('err','16 位');
 assert.deepEqual(errors,[]);
 await click('exit');await click('submit');await page.waitForFunction(()=>document.body.innerText.includes('工作台已关闭'));
 console.log('Workstation launch, three API formats, offline guards, SSH input validation OK')
})().catch(async e=>{console.error(String(e.stack).split('http:')[0].slice(0,350));if(page)console.log('ui',(await page.locator('body').innerText({timeout:1000})).slice(0,320));process.exitCode=1}).finally(async()=>{
 if(appLink){const url=new URL(appLink);await fetch(url.origin+'/api',{method:'POST',headers:{Origin:url.origin,Authorization:'Bearer '+url.hash.slice(1)},body:'{"Action":"exit"}'}).catch(()=>{});}if(browser)await browser.close();if(server)server.close();if(work&&!work.killed)work.kill()
})

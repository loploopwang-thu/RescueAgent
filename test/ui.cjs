const {spawn}=require('node:child_process'),{chromium}=require("playwright"),path=require("node:path"),http=require("node:http"),{pathToFileURL}=require("node:url"),assert=require('node:assert/strict'),os=require('node:os'),fs=require('node:fs');
let browser,page,work,api;
const workdir=path.join(process.env.RESCUE_OUT||path.join(__dirname,'../dist'),'RescueAgent-工作机');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'Rescue-ui-test-'));
const start=async()=>{
  work=spawn(process.execPath,[path.join(workdir,'app','work.cjs'),'--no-browser'],{windowsHide:true,env:{...process.env,LOCALAPPDATA:tmp}});
  const link=await new Promise((resolve,reject)=>{let txt='';work.stdout.on('data',b=>{txt+=b;const m=txt.match(/http:\/\/127\.0\.0\.1:\d+\/#[0-9a-f]{64}/);if(m)resolve(m[0])});work.on('error',reject);work.once('exit',()=>reject(Error('early exit')))});
  await page.goto(link);await page.locator('#app').waitFor()
};
(async()=>{
 browser=await chromium.launch({channel:'msedge',headless:true,args:['--disable-background-networking']});
 const errors=[];
 page=await browser.newPage({viewport:{width:1366,height:820}});
 page.setDefaultTimeout(5300);
 page.on('pageerror',e=>errors.push(e.message));
 const snap=async(name,fullPage=false)=>page.screenshot({path:path.join(__dirname,name+'.png'),fullPage});
 const click=id=>page.locator('#'+id).click();
 const waitText=(id,text)=>page.waitForFunction(([id,t])=>document.getElementById(id).innerText.includes(t),[id,text]);
 const file=pathToFileURL(path.join(workdir,'app','ui.html')).href;
 await page.goto(file);assert(!(await page.locator('#key').isVisible()));await waitText('launchTitle','启动');await snap('file');
 let sent=0,mode='ok';
 api=http.createServer((req,res)=>{sent++;req.resume();res.setHeader('Content-Type','application/json');if(mode==='fail'){res.writeHead(401);res.end('{}')}else{assert.equal(req.headers.authorization,'Bearer test-placeholder');res.end(JSON.stringify({choices:[{message:{content:'OK'}}]}))}});
 await new Promise(r=>api.listen(0,'127.0.0.1',r));
 await start();await snap('dashboard');await click('navModel');await snap('model');
 await page.setViewportSize({width:1280,height:720});assert((await page.locator('#test').boundingBox()).y<680);await page.setViewportSize({width:1366,height:820});
 await click('test');await waitText('apiErr','API 地址');
 await page.fill('#key','test-placeholder');await page.locator('#url').pressSequentially('http://127.0.0.1:'+api.address().port+'/v1');await page.fill('#model','test-model');
 assert.equal(await page.inputValue('#key'),'test-placeholder');
 await click('test');await waitText('apiStatus','成功');await snap('success');
 await click('save');await waitText('apiStatus','已保存');
 const raw=fs.readFileSync(path.join(tmp,'RescueAgent','model.json'),'utf8');
 assert(!raw.includes('test-placeholder'));
 await page.reload();await page.locator('#app').waitFor();await click('navModel');
 assert.equal(await page.inputValue('#model'),'test-model');assert.equal(await page.inputValue('#key'),'');
 mode='fail';await click('test');await waitText('apiStatus','401');await snap('failed');
 await page.fill('#url','http://127.0.0.1:'+api.address().port+'/v1/chat/completions');
 await page.fill('#key','test-placeholder');await page.fill('#url','https://example.org/v1');await click('test');await waitText('apiErr','地址已变化');
 assert.equal(sent,2);
 await page.setViewportSize({width:390,height:844});await snap('mobile',true);
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=390));
 work.kill();await new Promise(r=>setTimeout(r,170));await start();await click('navModel');assert.equal(await page.inputValue('#model'),'test-model');
 await waitText('keyHint','重新填写');await click('forget');await click('submit');await waitText('apiStatus','已清空');
 assert(!fs.existsSync(path.join(tmp,'RescueAgent','model.json')));assert.deepEqual(errors,[]);
 console.log('OK standalone HTML, unpaired API tests, memory key, persisted settings, 401, changed host, restart, clear and mobile.')
})().catch(async e=>{console.log('FAIL',e.message.slice(0,250).split('/#')[0],e.stack.split('\n').filter(l=>l.includes('check.cjs')).slice(-1)[0]);if(page){console.log((await page.innerText('body')).slice(-360));await page.screenshot({path:path.join(__dirname,'debug.png')})}process.exitCode=1}).finally(async()=>{work?.kill();api?.close();await browser?.close()})

'use strict';
const http=require('node:http'),net=require('node:net'),os=require('node:os'),crypto=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const {identity,allowed,connectPE,wire,Port,Protocol}=require('./link.cjs');
const {endpoint,ask,promptData,parsePlan}=require('./model.cjs');
const ui=fs.readFileSync(path.join(__dirname,'ui.html'));
// Only the three non-secret settings and the need for a key may survive restart.
// Neither the local status API nor the browser's storage receives a saved key.
const settingsFile=path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local'),'RescueAgent','model.json');
let saved=null,needsKey=false,remembered=false,verified=false,testResult=null,revision=0;
let settingsWarning='',lastGood=null;
function publicFields(c){return {Protocol:c.Protocol,URL:c.URL.trim(),Model:c.Model.trim()}}
function profile(){
  return {Settings:saved?publicFields(saved):null,HasKey:!!saved?.Key,NeedsKey:needsKey,
    Remembered:remembered,Verified:verified,Revision:revision,Warning:settingsWarning};
}
try{
  if(fs.existsSync(settingsFile)){
    const data=JSON.parse(fs.readFileSync(settingsFile,'utf8'));
    endpoint(data);
    saved={...publicFields(data),Key:''};needsKey=data.NeedsKey===true;remembered=true;
  }
}catch{settingsWarning='无法读取上次的模型配置，请重新填写。'}
function draft(input){
  const target=endpoint(input);
  const c=publicFields(input);
  c.Key=String(input.Key||'').trim();
  if(c.Key&&(!/^[\x21-\x7e]+$/.test(c.Key)||c.Key.length>4096))throw Error('API Key 中含空格或非法字符，请只粘贴密钥本身。');
  if(input.UseSavedKey){
    if(!saved?.Key||input.Revision!==revision||target!==endpoint(saved)||c.Protocol!==saved.Protocol){
      throw Error('接口已变化，请重新输入此服务的密钥。');
    }
    c.Key=saved.Key;
  }
  return c;
}
function persist(c,remember){
  try{
    if(!c||!remember){
      if(remembered||settingsWarning)fs.rmSync(settingsFile,{force:true});
    }else{
      fs.mkdirSync(path.dirname(settingsFile),{recursive:true});
      const meta={...publicFields(c),NeedsKey:!!c.Key};
      const tmp=settingsFile+'.'+crypto.randomBytes(6).toString('hex')+'.tmp';
      fs.writeFileSync(tmp,JSON.stringify(meta),{flag:'wx',mode:0o600});
      fs.renameSync(tmp,settingsFile);
    }
  }catch{throw Error('无法更新本机模型配置文件，请检查当前用户的本地应用数据目录权限。')}
  verified=!!c&&((verified&&sameConfig(saved,c))||sameConfig(lastGood,c));
  saved=c;needsKey=false;remembered=!!c&&remember;revision++;
  settingsWarning='';lastGood=null;testResult=null;v.APIStatus='';
}
function sameConfig(a,b){
  return !!a&&!!b&&a.Protocol===b.Protocol&&a.Model===b.Model&&a.Key===b.Key&&endpoint(a)===endpoint(b);
}
async function connectionTest(c,id){
  const start=Date.now();
  v.Busy='正在测试模型连接';testResult=null;lastGood=null;
  const result={Id:id,Endpoint:endpoint(c),OK:false};
  try{
    await ask(c,'仅回复 OK。','连接测试，不含设备数据。',30000);
    result.OK=true;result.Message='连接成功';lastGood=c;
  }catch(e){result.Message=e.message}
  finally{
    result.Ms=Date.now()-start;
    if(sameConfig(saved,c))verified=result.OK;
    testResult=result;v.Busy='';log('模型测试 · '+result.Message);
  }
}
function fresh(){
  return {State:'idle',Address:'',Peer:'',Code:'',Status:'在故障机的 WinPE 中启动 RescuePE.exe，选择内网 IP 并取得 B 码。',Busy:'',Diagnosis:'',APIStatus:'',Note:'',CanRepair:false,Reports:[],Events:[]};
}
const v=fresh();
let active=null;
function log(Text){
  v.Events.push({Time:new Date().toTimeString().slice(0,8),Text});
  if(v.Events.length>80)v.Events.shift();
}
function stop(s,msg){
  if(!s||active!==s)return;
  active=null;
  clearTimeout(s.timeout);clearInterval(s.ping);clearTimeout(s.query?.timer);
  s.query?.reject(Error('未收到 PE 的完整回复，请在现场查看实际状态'));
  s.raw?.destroy();s.client?.end();s.ticket='';
  Object.assign(v,{State:'idle',Status:msg,Code:'',CanRepair:false});log(msg);
}
function incoming(s,r){
  if(s!==active)return;
  if(v.State==='pending'){
    if(r.Protocol!==Protocol||r.Environment!=='WinPE')return stop(s,'版本或设备类型不匹配。请使用 1.2 版 WinPE 端。');
    clearTimeout(s.timeout);
    s.expires=Date.now()+1800000;
    Object.assign(v,{State:'ready',Code:'',Status:'SSH 已连接，现场核验已完成。会话约 30 分钟。'});
    log('WinPE · SSH 连接已建立');
    s.timeout=setTimeout(()=>stop(s,'会话已到期。请重新连接'),1800000);
    s.ping=setInterval(()=>{
      if(s===active&&!s.query&&!v.Busy)rpc(s,{Op:'ping'},8000).catch(()=>stop(s,'设备已离线'));
    },12000);
    return;
  }
  const q=s.query;
  if(!q||q.op!==r.Op||typeof r.OK!=='boolean')return stop(s,'响应与请求不符');
  clearTimeout(q.timer);s.query=null;q.resolve(r);
}
function connect(ip,code){
  if(active||v.Busy)throw Error('请先结束当前任务或连接');
  if(!allowed(ip))throw Error('请填写故障机显示的内网 IPv4，不能使用公网或本机回环地址。');
  const pin=String(code||'').replace(/ /g,'').toUpperCase();
  if(!/^[A-F0-9]{16}$/.test(pin))throw Error('请填写 PE 窗口的 16 位 B 码。');
  const id=identity(),s={};
  const onFail=message=>stop(s,message);
  active=s;
  Object.assign(v,fresh(),{State:'connecting',Peer:ip,Status:'正在建立 SSH 连接并校验故障机身份。',APIStatus:v.APIStatus});
  log('正在连接 WinPE 的 SSH 子系统');
  s.timeout=setTimeout(()=>onFail('未能连接故障机。请检查 IP、网线及 PE 端 TCP 43217 是否可达。'),12000);
  s.raw=net.createConnection({host:ip,port:Port,family:4});
  s.raw.on('error',()=>onFail('连接失败或中断。请核对 PE 窗口和内网地址，写入时不要重试。'));
  s.raw.once('connect',()=>{
    if(s!==active)return;
    clearTimeout(s.timeout);s.timeout=setTimeout(()=>onFail('身份核验超时，请重新连接。'),180000);
    v.Address=s.raw.localAddress;
    try{
      s.client=connectPE(s.raw,pin,id,()=>{
        if(active!==s||v.State!=='connecting')return;
        Object.assign(v,{State:'pending',Code:id.code,Status:'已核对 B 码。请在 PE 端核对 A 的地址，再输入下方 A 码。'});
        log('SSH 主机身份匹配，等待现场确认');
      },ch=>{
        if(active!==s){ch.destroy();return}
        const closed=()=>onFail('SSH 通道已关闭。如曾申请修复，请在故障机核实结果。');
        s.send=wire(ch,r=>incoming(s,r),closed);
      },onFail);
    }catch{onFail('无法启动 SSH 客户端。请确认安装包完整。')}
  });
}
async function rpc(s,q,ms){
  if(s.query)await s.query.promise;
  if(active!==s||v.State!=='ready'||s.query)throw Error('连接不可用');
  let resolve,reject;
  const promise=new Promise((y,n)=>{resolve=y;reject=n});
  const timer=setTimeout(()=>stop(s,'等待 PE 响应超时，请在现场核实实际状态'),ms);
  s.query={promise,resolve,reject,timer,op:q.Op};
  try{s.send(q)}catch{stop(s,'设备已离线')}
  return promise;
}
async function request(s,op){
  if(!s||s!==active||v.State!=='ready')throw Error('连接已结束');
  const q={Op:op},fix=op==='repair';
  if(fix){
    if(!v.CanRepair||!s.ticket||s.expires-Date.now()<600000)throw Error('修复条件未满足或会话剩余不足 10 分钟，请重新配对并诊断');
    q.Ticket=s.ticket;
  }
  s.ticket='';v.CanRepair=false;
  v.Busy=({volumes:'检测卷与分区',windows:'定位离线 Windows',boot:'核对 EFI 和 BCD',space:'读取卷的可用空间',sources:'检查引导源文件',logs:'检查启动日志元信息',repair:'请前往故障机确认，等待 PE 备份和修复'})[op];
  log('A → B　'+v.Busy);
  const r=await rpc(s,q,fix?600000:50000);
  if(active!==s)throw Error('连接已中断');
  if(typeof r.Summary!=='string'||(r.Facts!=null&&(!Array.isArray(r.Facts)||r.Facts.some(x=>typeof x!=='string'))))throw Error('设备报告格式错误');
  if(op==='boot'&&r.Eligible===true&&r.OK&&typeof r.Ticket==='string'&&/^[0-9a-f]{48}$/.test(r.Ticket)){v.CanRepair=true;s.ticket=r.Ticket}
  v.Reports.push({Op:op,Summary:r.Summary,Facts:r.Facts||[],OK:r.OK,Eligible:!!r.Eligible});
  log('B → A　'+r.Summary.slice(0,500));
  if(!r.OK)throw Error(r.Summary.slice(0,500));
}
async function model(c,ins,p){
  log('调用已配置的模型 API');v.Busy='等待模型 '+c.Model+' 返回';
  try{const text=await ask(c,ins,p);v.APIStatus='调用成功，模型 '+c.Model;verified=true;return text}
  catch(e){v.APIStatus=e.message;verified=false;lastGood=null;throw e}
}
async function job(s,q){
  if(q.Action==='repair'){v.Diagnosis='';v.Note='';return request(s,'repair')}
  v.Reports=[];v.Diagnosis='';v.Note='正在获取故障机报告。';
  const problem=q.Problem||'未提供症状，仅根据设备报告分析。';
  const ai=q.Action==='ai', c=q.Config;
  let reason='',extra=[];
  await request(s,'volumes');
  await request(s,'windows');
  if(ai){
    try{
      const plan=await model(c,'根据用户症状和已发现的卷与 Windows 文件，选择有用的补充检查。space 读取可用空间，sources 检查引导源文件和 PE 修复工具，logs 仅检查启动日志存在性及大小。随后程序一定会查 EFI 与 BCD。仅返回由以上英文代号组成的 JSON 数组，最多三个，无需补查可返回 []。',promptData(problem,v.Reports));
      extra=parsePlan(plan);
      log(extra.length?'AI 选择补查项目 · '+extra.join('、'):'AI 未要求补充检查');
    }catch(e){reason=e.message;log('无法取得可用的 AI 检查计划，将继续基本检查。')}
  }
  for(const op of extra)await request(s,op);
  await request(s,'boot');
  if(ai&&!reason&&s===active){
    try{
      const report=await model(c,'用中文简述已知事实、可能原因与下一步，区分缺失和不可读。只根据实际检测报告作答，不假定磁盘损坏。日志只检查元信息。仅当 boot.Eligible 为 true 才能申请重建，且需要双端确认。限 300 字。',promptData(problem,v.Reports));
      if(s!==active)return;
      v.Diagnosis=report;
      log('已收到模型解释，修复权限由 PE 单独判断。');
    }catch(e){reason=e.message}
  }
  v.Note=reason?'模型调用未完成，以下是 PE 检查结果。'+reason:
    ai?'来源为 WinPE。'+(extra.length?'AI 选择了 '+extra.length+' 项补查。':'执行了基本检查。'):
       '来源为 WinPE，执行了基本检查，未调用模型。';
}
function handle(q){
  if(q.Action==='status')return;
  if(v.Busy)throw Error('请等待当前任务完成');
  const s=active;
  if(q.Action==='save'){
    const c=draft(q.Config);
    if(q.Config.Revision!==revision)throw Error('配置已在其他页面更新，请刷新工作台重新确认。');
    persist(c,q.Remember===true);log('已保存模型配置');return;
  }
  if(q.Action==='forget'){persist(null,false);log('已清除模型配置');return}
  if(q.Action==='test'){
    if(typeof q.Id!=='string'||!/^[a-f0-9-]{8,64}$/.test(q.Id))throw Error('请刷新工作台再测试');
    connectionTest(draft(q.Config),q.Id);return;
  }
  if(q.Action==='exit'){
    if(s)throw Error('请先结束连接');
    v.Status='工作台已关闭，可以关闭此页面。';
    server.close();setTimeout(()=>server.closeAllConnections(),500).unref();return;
  }
  if(q.Action==='connect')return connect(q.IP,q.Code);
  if(q.Action==='disconnect')return stop(s,'已结束连接');
  if(!['scan','ai','repair'].includes(q.Action))throw Error('未知操作');
  if(!s||v.State!=='ready')throw Error('请先完成设备配对');
  if(q.Action==='ai'){
    if(!saved||needsKey||q.Revision!==revision)throw Error('请先核对并保存当前模型配置。');
    q.Config=saved;
  }
  if(q.Action==='ai'&&(q.Confirm!=='SEND'||typeof q.Problem!=='string'||q.Problem.length>1000))throw Error('请核对症状并同意发送摘要');
  if(q.Action==='repair'&&(!v.CanRepair||q.Confirm!=='REQUEST'))throw Error('修复申请未确认');
  v.Busy='任务准备中';
  job(s,q).catch(e=>{log('提示　'+e.message);v.Note='操作未完成。'+e.message}).finally(()=>{v.Busy=''});
}
const token=crypto.randomBytes(32).toString('hex');
let host;
const server=http.createServer({requestTimeout:12000,headersTimeout:6000,maxHeaderSize:8192},async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Frame-Options','DENY');res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  if(req.headers.host!==host)return res.writeHead(403).end();
  if(req.method==='GET'&&req.url==='/')return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(ui);
  if(req.url!=='/api'||req.method!=='POST'||req.headers.origin!=='http://'+host||req.headers.authorization!=='Bearer '+token)return res.writeHead(403).end();
  res.setHeader('Content-Type','application/json');
  try{
    const chunks=[];let size=0;
    for await(const b of req){size+=b.length;if(size>32768)throw Error('请求过大');chunks.push(b)}
    handle(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    res.end(JSON.stringify({...v,Profile:profile(),Test:testResult}));
  }catch(e){res.end(JSON.stringify({Error:e instanceof SyntaxError?'请求格式错误':e.message}))}
});
server.listen(0,'127.0.0.1',()=>{
  host='127.0.0.1:'+server.address().port;
  const url='http://'+host+'/#'+token;
  console.log('Rescue Agent 工作机 1.2\n请保留此窗口。若浏览器未打开，在本机复制下方完整链接，勿分享。\n'+url);
  if(!process.argv.includes('--no-browser')&&process.env.RESCUE_NO_BROWSER!=='1'){
    const exe=path.join(process.env.SystemRoot,'System32','rundll32.exe');
    require('node:child_process').spawn(exe,['url.dll,FileProtocolHandler',url],{windowsHide:true,stdio:'ignore'}).on('error',()=>{});
  }
});

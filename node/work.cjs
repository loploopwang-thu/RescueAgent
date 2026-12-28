'use strict';
const http=require('node:http'),tls=require('node:tls'),os=require('node:os'),crypto=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const {identity,allowed,codes,wire,Port,Protocol}=require('./link.cjs');
const {endpoint,ask,promptData}=require('./model.cjs');
const ui=fs.readFileSync(path.join(__dirname,'ui.html'));
function addresses(){
  return [...new Set(['127.0.0.1',...Object.values(os.networkInterfaces()).flat().filter(a=>a&&!a.internal&&allowed(a.address)).map(a=>a.address)])];
}
function fresh(){
  return {State:'idle',Address:'',Addresses:addresses(),Peer:'',Code:'',Status:'选择工作机内网地址或单机演练，然后开启配对。',Busy:'',Diagnosis:'',APIStatus:'',Demo:false,CanRepair:false,Reports:[],Events:[]};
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
  s.server.close();s.socket?.destroy();s.raw?.destroy();s.ticket='';
  Object.assign(v,{State:'idle',Status:msg,Code:'',CanRepair:false});log(msg);
}
function paired(s){
  if(active!==s||!s.approved||!s.hello||v.State!=='pending')return;
  clearTimeout(s.timeout);
  s.send(s.hello);
  s.expires=Date.now()+1800000;
  Object.assign(v,{State:'ready',Code:'',Demo:s.hello.Demo,Status:'TLS 1.3 已配对，会话有效期 30 分钟。'});
  log('双向配对成功');
  s.timeout=setTimeout(()=>stop(s,'会话已到期。请重新配对'),1800000);
  s.ping=setInterval(()=>{
    if(s===active&&!s.query&&!v.Busy)rpc(s,{Op:'ping'},8000).catch(()=>stop(s,'设备已离线'));
  },12000);
}
function incoming(s,r){
  if(s!==active)return;
  if(v.State==='pending'){
    if(s.hello||r.Protocol!==Protocol||typeof r.Demo!=='boolean'||(!r.Demo&&v.Peer.startsWith('127.')))return stop(s,'设备类型或协议无效');
    s.hello={Protocol,Demo:r.Demo};paired(s);return;
  }
  const q=s.query;
  if(!q||q.op!==r.Op||typeof r.OK!=='boolean')return stop(s,'响应与请求不符');
  clearTimeout(q.timer);s.query=null;q.resolve(r);
}
function listen(ip){
  if(active||v.Busy)throw Error('请先结束当前任务或连接');
  if(!addresses().includes(ip))throw Error('请选择本机内网地址');
  const s={};s.server=tls.createServer({...identity(),handshakeTimeout:12000},socket=>{
    if(active!==s||s.socket)return socket.destroy();
    s.socket=socket;
    const [a,b]=codes(socket);s.b=b;
    Object.assign(v,{State:'pending',Code:a,Peer:socket.remoteAddress,Status:'请与身边的设备互填配对码，3 分钟内有效。'});
    log('请核对两端的 8 位配对码');
    clearTimeout(s.timeout);s.timeout=setTimeout(()=>stop(s,'配对超时，请重新开启'),180000);
    s.send=wire(socket,r=>incoming(s,r),()=>stop(s,'设备连接已中断，请在 PE 查看实际结果。修复中断时请勿直接重试。'));
  });
  active=s;Object.assign(v,fresh(),{State:'listening',Address:ip,Status:'请在 PE 端输入此 IP，等待设备连接，最长 5 分钟。',APIStatus:v.APIStatus});
  s.server.on('connection',raw=>{
    if(s!==active||s.raw||!allowed(raw.remoteAddress))return raw.destroy();
    s.raw=raw;s.server.close();
    raw.on('error',()=>raw.destroy());
  });
  s.server.on('tlsClientError',()=>stop(s,'TLS 握手未完成，请核对设备后重试'));
  s.server.on('error',()=>stop(s,'无法监听 TCP 43217，请检查地址或关闭重复启动的工作机窗口'));
  s.server.maxConnections=1;
  s.timeout=setTimeout(()=>stop(s,'等待超时，请重新开启配对'),300000);
  s.server.listen(Port,ip);log('开始等待设备，端口 '+Port);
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
  v.Busy=({volumes:'检测卷与分区',windows:'定位离线 Windows',boot:'核对 EFI 和 BCD',repair:'请前往故障机确认，等待 PE 备份和修复'})[op];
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
  try{const text=await ask(c,ins,p);v.APIStatus='调用成功，模型 '+c.Model;return text}
  catch(e){v.APIStatus=e.message;throw e}
}
async function job(s,q){
  const c=q.Config;
  if(q.Action==='test')return model(c,'仅回复 OK。','连接测试，不含设备数据。');
  if(q.Action==='repair'){v.Diagnosis='';return request(s,'repair')}
  v.Reports=[];v.Diagnosis='';
  const problem=(v.Demo?'【模拟数据】':'')+(q.Problem||'');
  await request(s,'volumes');
  let ai=q.Action==='ai',next='windows',reason='';
  if(ai){
    try{
      const choice=await model(c,'下一步只允许只读检查。从 windows（定位系统）与 boot（定位系统并核对 EFI）中选择一项，仅回复 windows 或 boot。',promptData(problem,v.Reports));
      if(choice.toLowerCase()==='boot')next='boot';
      log('下一项只读检查为 '+next+(/^(windows|boot)$/i.test(choice)?'（模型选择）':'（使用默认顺序）'));
    }catch(e){reason=e.message;ai=false;log(reason+'，继续本地检查')}
  }
  if(next==='windows')await request(s,'windows');
  await request(s,'boot');
  if(ai){
    try{
      v.Diagnosis=await model(c,'请用中文分三点简述证据、可能原因、下一步及风险，限 250 字。程序只支持已核实的单系统 UEFI 的 BCD 缺失修复。若 Eligible 为 false，不建议一键修复。',promptData(problem,v.Reports));
      log('模型意见已返回，写入资格由 PE 本地检查决定');
    }catch(e){reason=e.message}
  }
  if(reason)v.Diagnosis=reason+'。已完成本地检查，本次没有模型结论。';
}
function handle(q){
  if(q.Action==='status')return;
  if(v.Busy)throw Error('请等待当前任务完成');
  const s=active;
  if(q.Action==='exit'){
    if(s)throw Error('请先结束连接');
    v.Status='工作台已关闭，可以关闭此页面。';
    server.close();setTimeout(()=>server.closeAllConnections(),500).unref();return;
  }
  if(q.Action==='listen')return listen(q.IP);
  if(q.Action==='disconnect')return stop(s,'已结束会话');
  if(q.Action==='confirm'){
    if(!s||v.State!=='pending'||s.approved||typeof q.Code!=='string'||!/^\d{8}$/.test(q.Code))throw Error('请核对 B 端的 8 位配对码');
    if(!crypto.timingSafeEqual(Buffer.from(q.Code),Buffer.from(s.b)))return stop(s,'B 端配对码不匹配，已断开');
    v.Status='已提交，等待另一端确认。';s.approved=true;return paired(s);
  }
  if(!['test','scan','ai','repair'].includes(q.Action))throw Error('未知操作');
  if(q.Action!=='test'&&(!s||v.State!=='ready'))throw Error('请先完成设备配对');
  if(q.Action==='test'||q.Action==='ai')endpoint(q.Config);
  if(q.Action==='ai'&&(q.Confirm!=='SEND'||typeof q.Problem!=='string'||q.Problem.length>1000))throw Error('请核对症状并同意发送摘要');
  if(q.Action==='repair'&&(!v.CanRepair||q.Confirm!=='REQUEST'))throw Error('修复申请未确认');
  v.Busy='任务准备中';
  job(s,q).catch(e=>{log('提示　'+e.message);if(q.Action==='ai')v.Diagnosis=e.message}).finally(()=>{v.Busy=''});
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
    res.end(JSON.stringify(v));
  }catch(e){res.end(JSON.stringify({Error:e instanceof SyntaxError?'请求格式错误':e.message}))}
});
server.listen(0,'127.0.0.1',()=>{
  host='127.0.0.1:'+server.address().port;
  const url='http://'+host+'/#'+token;
  console.log('Rescue Agent 工作机 1.0\n请保留此窗口。若浏览器未打开，在本机复制下方完整链接，勿分享。\n'+url);
  if(!process.argv.includes('--no-browser')&&process.env.RESCUE_NO_BROWSER!=='1'){
    const exe=path.join(process.env.SystemRoot,'System32','rundll32.exe');
    require('node:child_process').spawn(exe,['url.dll,FileProtocolHandler',url],{windowsHide:true,stdio:'ignore'}).on('error',()=>{});
  }
});

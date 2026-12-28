'use strict';
// Standalone practice peer. Loopback only, no system or disk access.
const tls=require('node:tls'),crypto=require('node:crypto');
const {Port,Protocol,codes,wire}=require('./link.cjs');
const rl=require('node:readline').createInterface({input:process.stdin,output:process.stdout,crlfDelay:Infinity});
const lines=rl[Symbol.asyncIterator]();
async function input(prompt){
  process.stdout.write(prompt);
  const {value,done}=await lines.next();if(done)throw Error('输入已关闭');
  return value.trim();
}
let socket,ended=false,timeout;
function end(reason){
  if(ended)return;ended=true;
  clearTimeout(timeout);socket?.destroy();console.log('\n'+reason);rl.close();process.stdin.pause();
}
async function run(){
  console.log('Rescue Agent · B 端演练\n仅使用内存中的虚拟故障。请先在工作机选择 127.0.0.1 并开启配对。');
  await input('按 Enter 连接本机工作台。');
  socket=tls.connect({host:'127.0.0.1',port:Port,minVersion:'TLSv1.3',rejectUnauthorized:false});
  timeout=setTimeout(()=>end('连接超时'),12000);
  socket.on('error',()=>end('请先在工作机开启 127.0.0.1 配对，再重新运行演练。'));
  socket.once('secureConnect',()=>{
    clearTimeout(timeout);timeout=setTimeout(()=>end('配对超时'),180000);
    const [a,b]=codes(socket);
    let verified=false,ready=false,restored=false,ticket='',busy=false;
    async function recv(q){
      if(!verified||busy)return end('收到意外消息');
      if(!ready){
        if(q.Protocol!==Protocol||q.Demo!==true)return end('配对失败');
        ready=true;clearTimeout(timeout);timeout=setTimeout(()=>end('会话到期'),1800000);
        console.log('配对成功。请回到工作机进行诊断。');return;
      }
      const op=q.Op;
      if(op==='ping')return send({Op:op,OK:true});
      busy=true;
      const r={Op:op,OK:true,Facts:[]},t=ticket;ticket='';
      if(op==='volumes'){
        r.Summary='演练中发现 GPT 内置盘和 PE 启动盘';
        r.Facts=['磁盘 0 / 分区 1 / 无盘符 / EFI / FAT32','磁盘 0 / 分区 3 / D: / NTFS','磁盘 1 / U: / USB','X: 正在运行的 PE'];
      }else if(op==='windows'){
        r.Summary='演练中 D: 为唯一候选 Windows';r.Facts=['D: / SYSTEM、winload.efi 和内核可读'];
      }else if(op==='boot'){
        r.Summary=restored?'演练中 BCD 已恢复':'演练中 EFI 启动管理器存在，BCD 缺失';
        r.Facts=['磁盘 0 / D: Windows / 同盘 EFI 分区 1','仅使用虚拟数据'];
        if(!restored){r.Eligible=true;r.Ticket=ticket=crypto.randomBytes(24).toString('hex')}
      }else if(op==='repair'&&t&&t===q.Ticket&&!restored){
        if(await input('\n演练中输入 YES 确认模拟修复，其他输入拒绝: ')==='YES'){
          restored=true;r.Summary='演练中已模拟备份和修复，未读写磁盘';
        }else{r.OK=false;r.Summary='演练端拒绝，未修改'}
      }else{r.OK=false;r.Summary='请求已过期或不支持'}
      console.log('\n'+op+'　'+r.Summary);busy=false;send(r);
    }
    const send=wire(socket,q=>recv(q).catch(()=>end('会话已中断')),()=>end('连接已结束。'));
    console.log('\nB 端配对码（请在工作机填入）: '+b);
    input('输入工作机页面显示的 A 端配对码: ').then(code=>{
      if(code!==a)return end('配对码错误，已断开。');
      verified=true;send({Protocol,Demo:true});
    }).catch(()=>end('输入已关闭'));
  });
}
run().catch(()=>end('演练结束。'));

'use strict';
const crypto=require('node:crypto');
const {isIPv4}=require('node:net');
const {Client,utils}=require('ssh2');
const Port=43217,Protocol='Rescue/2',Subsystem='rescue-agent-v2';

function allowed(ip){
  return typeof ip==='string'&&isIPv4(ip)&&/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.)/.test(ip);
}
function fingerprint(raw){
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0,16).toUpperCase();
}
function identity(){
  const pair=utils.generateKeyPairSync('ed25519');
  return {key:pair.private,code:fingerprint(utils.parseKey(pair.public).getPublicSSH())};
}
function connectPE(raw,peerCode,id,verified,opened,fail){
  const client=new Client();
  let rejected=false,authenticated=false;
  client.on('error',()=>fail(rejected?'B 码与故障机 SSH 主机密钥不匹配，已断开。请在 PE 重新启动并核对。':
    authenticated?'SSH 会话异常中断，请在 PE 窗口确认设备状态。':'SSH 握手或身份核验失败，请确认两端均为 1.2 并重新启动配对。'));
  client.once('close',()=>fail('SSH 连接已结束。若曾申请修复，请在 PE 端核实结果。'));
  client.once('ready',()=>{
    authenticated=true;
    client.subsys(Subsystem,(err,channel)=>{
      if(err)return fail('PE 拒绝了专用 SSH 子系统。请确认客户端版本。');
      opened(channel);
    });
  });
  client.connect({
    sock:raw,username:'rescue',privateKey:id.key,readyTimeout:180000,
    algorithms:{serverHostKey:['ssh-ed25519']},
    hostVerifier:key=>{
      if(fingerprint(key)!==peerCode){rejected=true;return false}
      verified();return true;
    }
  });
  return client;
}
function wire(socket, onMessage, onClose) {
  let buf=Buffer.alloc(0);
  socket.on('error',()=>socket.destroy());
  socket.on('close',onClose);
  socket.on('data',data=>{
    buf=Buffer.concat([buf,data]);
    try {
      while(buf.length>=4){
        const n=buf.readUInt32BE();
        if(n<1||n>65536)throw new Error('无效帧');
        if(buf.length<n+4)return;
        const item=JSON.parse(buf.subarray(4,4+n).toString('utf8'));
        buf=buf.subarray(n+4);
        if(!item||typeof item!=='object'||Array.isArray(item))throw new Error('无效消息');
        onMessage(item);
        if(socket.destroyed)return;
      }
    }catch{socket.destroy()}
  });
  return item=>{
    const b=Buffer.from(JSON.stringify(item));
    if(b.length>65536||socket.destroyed)throw new Error('连接不可用');
    const hdr=Buffer.alloc(4);hdr.writeUInt32BE(b.length);
    socket.write(Buffer.concat([hdr,b]));
  }
}

module.exports={allowed,identity,connectPE,wire,Port,Protocol};

'use strict';
const crypto = require('node:crypto');
const {isIPv4} = require('node:net');
const Port = 43217, Protocol = 'Rescue/1';
function allowed(ip) {
  return isIPv4(ip) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|127\.)/.test(ip);
}
// Create a new in-memory self-signed identity for each single-use listener.
// The two separate codes bind the operators' out-of-band check to this TLS session.
function identity() {
  const {privateKey,publicKey}=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  function der(tag, ...fields) {
    const b=Buffer.concat(fields), n=b.length;
    if(n>65535) throw new Error('certificate too large');
    return Buffer.concat([Buffer.from([tag,...(n<128?[n]:n<256?[129,n]:[130,n>>8,n&255])]),b]);
  }
  const seq=(...a)=>der(48,...a), hex=s=>Buffer.from(s,'hex');
  const name=seq(der(49,seq(hex('0603550403'),der(12,Buffer.from('Rescue Agent')))));
  const algo=seq(hex('06082a8648ce3d040302'));
  const time=offset=>der(23,Buffer.from(new Date(Date.now()+offset).toISOString().replace(/\D/g,'').slice(2,14)+'Z'));
  const body=seq(hex('020101'),algo,name,seq(time(-3600000),time(7200000)),name,publicKey.export({type:'spki',format:'der'}));
  const cert=seq(body,algo,der(3,hex('00'),crypto.sign('sha256',body,privateKey)));
  const x509=new crypto.X509Certificate(cert);
  if(!x509.verify(publicKey)) throw new Error('未能生成会话证书');
  return {key:privateKey.export({type:'pkcs8',format:'pem'}),cert:x509.toString(),minVersion:'TLSv1.3',maxVersion:'TLSv1.3',secureOptions:crypto.constants.SSL_OP_NO_TICKET};
}
function codes(socket) {
  const b=socket.exportKeyingMaterial(16,'EXPORTER-RescueAgent-Pair-v1',Buffer.alloc(0));
  return [0,8].map(i=>(b.readBigUInt64BE(i)%100000000n).toString().padStart(8,'0'));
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
module.exports={allowed,identity,codes,wire,Port,Protocol};

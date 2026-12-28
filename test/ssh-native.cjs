'use strict';
const net=require('node:net');
const {connectPE,identity,wire}=require('../node/link.cjs');
const [port,pin]=process.argv.slice(2);
const id=identity();
process.stdout.write(id.code+'\n');
const s=net.createConnection({host:'127.0.0.1',port:Number(port)});
let ok=false;
const deadline=setTimeout(()=>process.exit(1),10000);
s.once('connect',()=>connectPE(s,pin,id,()=>{},ch=>{
  const send=wire(ch,r=>{
    if(r.Op!=='volumes'||r.OK!==false||r.Eligible||r.Ticket||!r.Summary.includes('WinPE'))process.exit(1);
    ok=true;send({Op:'finish'});
  },()=>{});
  send({Op:'volumes'});
},()=>{
  clearTimeout(deadline);
  process.exit(ok?0:1);
}));

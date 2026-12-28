import {initFujitsu,readFujitsu} from './fujitsu.js?v=1.5.4';

// This is a fingerprint of this particular ESPHome build, NOT a UART decoder.
// F = 0xf0; 0 = 0x00. Unknown and ambiguous bursts must never become writes.
const requests=[
 ['Init1','FFFFFFFFFF000',initFujitsu(1)],
 ['Init2','FFFFFFFFFFFFF0FF0',initFujitsu(2)],
 ['CAP','0FFFF0FFFF0FFFF0FFFFFFFF0FFFFFFFFFFFFFFFFFFFFF0FFFFF0FFFF0FFF0F00000',
   readFujitsu([0x130,0x131,0x142,0x143,0x150,0x151,0x152,0x153,0x170,0x171,0x193])],
 ['A','0FFFFFFFFFFFFFFFFFFFF0FFFFFFFF0FFFFF0FFFFF0FF00FF0FF0',
   readFujitsu([0x1000,0x1001,0x1002,0x1003,0x1011,0x1023,0x10a0,0x10a9,0x1033])],
 ['B','0FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF0F00',
   readFujitsu([0x1100,0x1101,0x1102,0x1108,0x1120,0x1121,0x1144,0x2020,0x2021])]
];
export function matchBurst(bytes){
 const sig=Array.from(bytes,v=>v===240?'F':v===0?'0':'?').join('');
 const item=requests.find(r=>r[1]===sig);
 return item?{name:item[0],bytes:Uint8Array.from(item[2])}:null;
}
// At 48 kbaud a CH340 8N1 character occupies two ESP32 bit times.
// Preserve the sampled centers, including inverted start and stop levels.
// Duplicate each reply within one USB write. Only one reply per request
// is consumed by this ESPHome component.
export function encode48(frame){
 const samples=Array(frame[0]===1?4:9).fill(0);
 for(const b of frame){
   samples.push(1,1,1,1,1);
   for(let i=0;i<8;i++)for(let k=0;k<5;k++)samples.push(1-((b>>i)&1));
   samples.push(0,0,0,0,0);
 }
 samples.push(...Array(40).fill(0));
 const out=[];
 for(let i=0;i+9<samples.length;i+=10){
    let v=0;
    for(let k=0;k<8;k++)v|=samples[i+1+k]<<k;
    out.push(v);
 }
 return Uint8Array.from([...out,...out]);
}
export function makeTable(engine){
 return requests.map(([name,sig,bytes])=>{
  const response=engine.handle(bytes).responses[0];
  if(!response)throw Error('缺少模擬回覆 '+name);
  return {name,sig,request:Array.from(bytes),reply:Array.from(response),wire:Array.from(encode48(response))};
 });
}
export class BurstReader {
 constructor(onBurst){this.onBurst=onBurst;this.reset();}
 reset(){clearTimeout(this.timer);this.pending=[];this.bad=false;}
 accept(bytes){
  clearTimeout(this.timer);
  if(this.pending.length+bytes.length>256)this.bad=true;
  else this.pending.push(...bytes);
  this.timer=setTimeout(()=>this.finish(),24);
 }
 finish(){
  const bytes=Uint8Array.from(this.pending),bad=this.bad;
  this.reset();
  if(bytes.length||bad)this.onBurst(bad?null:matchBurst(bytes),bytes);
 }
}

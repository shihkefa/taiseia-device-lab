// Experimental CH340 capture of a known, inverted TFSXW1 command set.
// Adapter UART is 24000 8N1. Never treat the samples as a verified checksum.
import {FUJITSU_GROUPS,initFujitsu,readFujitsu,writeFujitsu} from './fujitsu.js?v=1.5.5';

// Detect falling edges, then take the eight UART sample centers. Timings are
// integer half-ticks of the 24 kbaud clock. ESP symbol = 5, CH340 symbol = 2.
export function sample24(request) {
  const line=[0], samples=[];
  for(const byte of request) {
    line.push(1);
    for(let bit=0;bit<8;bit++)line.push(1-(byte>>bit&1));
    line.push(0);
  }
  line.push(0,0,0,0);
  for(let i=1;i<line.length-3;) {
    if(!line[i-1]||line[i]){i++;continue;}
    let b=0;
    for(let k=0;k<8;k++)b|=line[i+Math.floor((3+2*k)/5)]<<k;
    samples.push(b);i+=4;
  }
  return Uint8Array.from(samples);
}

// Three CH340 characters for each inverted ESP byte. Position the start edge
// inside the first symbol. Fixed start/stop bits fall between sample centers.
export function encode24(reply,repeat=true) {
  const wire=[];
  for(const byte of reply) {
    const bits=[1,...Array.from({length:8},(_,i)=>1-(byte>>i&1)),0];
    for(let j=0;j<30;j+=10) {
      let out=0;
      for(let k=0;k<8;k++){
        const offset=j+1+k-5;
        if(offset>=0)out|=bits[Math.floor(offset*2/5)]<<k;
      }
      wire.push(out);
    }
  }
  wire.push(0,0);
  return Uint8Array.from(repeat?[...wire,...wire]:wire);
}

const compact={
  CAP:[0x130,0x131,0x142,0x143,0x150,0x151,0x152,0x153,0x170,0x171,0x193],
  A:[0x1000,0x1001,0x1002,0x1003,0x1011,0x1023,0x10a0,0x10a9,0x1033],
  B:[0x1100,0x1101,0x1102,0x1108,0x1120,0x1121,0x1144,0x2020,0x2021]
};
const key=b=>Array.from(b).join(',');
const known=new Map();
function add(name,bytes,family='',addresses=[]) {
  const signature=key(sample24(bytes)),old=known.get(signature);
  if(old===null||old&&key(old.bytes)!==key(bytes)){known.set(signature,null);return;}
  known.set(signature,{name,bytes,family,addresses});
}
add('Init1',initFujitsu(1));add('Init2',initFujitsu(2));
for(const [family,groups] of [['ESPHome',compact],['Benas09',FUJITSU_GROUPS]]){
  for(const [name,ids] of Object.entries(groups))add(name,readFujitsu(ids),family);
}
const values=[
  [0x1001,[0,1,2,3,4]],
  [0x1002,Array.from({length:29},(_,i)=>160+5*i)],
  [0x1003,[0,2,5,8,11]],
  ...[0x1000,0x1011,0x1023,0x1100,0x1101,0x1102,0x1108,0x1120,0x1121,0x1144].map(id=>[id,[0,1]])
];
for(const [id,options] of values) {
  for(const v of options)add('Write',writeFujitsu([[id,v]]),'',[id]);
  add('Verify',readFujitsu([id]),'',[id]);
}
for(const [swing,position] of [[0x1011,0x1010],[0x1023,0x1022]]) {
  for(let v=1;v<=6;v++)add('Write',writeFujitsu([[swing,0],[position,v]]),'',[swing,position]);
  add('Verify',readFujitsu([swing,position]),'',[swing,position]);
}

export class Direct24 {
  constructor(){this.reset();}
  reset(){
    this.stage=0;this.family='';this.pending=[];this.writes=0;this.verifies=0;
  }
  match(raw) {
    if(!raw?.length||raw.length>256)return null;
    const signature=key(raw);
    let row=known.get(signature);
    if(row===null)return null;
    // ESPHome combines consecutive writes into one ordered readback.
    if(this.pending.length>1) {
      const check=readFujitsu(this.pending);
      if(key(sample24(check))===signature) {
        if(row && key(row.bytes)!==key(check))return null;
        row={name:'Verify',bytes:check,addresses:this.pending.slice()};
      }
    }
    if(!row)return null;
    if(row.name==='Init1'){this.reset();this.stage=1;}
    else if(row.name==='Init2'){
      if(this.stage<1)return null;
      this.reset();this.stage=2;
    }else if(row.family){
      if(this.stage<2 || this.family && this.family!==row.family)return null;
      const sequence=row.family==='ESPHome'?['CAP','A','B']:['init1','init2','init3','A','B','C'];
      const index=sequence.indexOf(row.name);
      if(index<0||index>this.stage-2)return null;
      this.family=row.family;
      this.stage=Math.max(this.stage,3+index);
      if(['A','B','C'].includes(row.name))this.pending=[];
    }else{
      if(!this.ready)return null;
      if(row.name==='Write'){
        for(const id of row.addresses)if(!this.pending.includes(id))this.pending.push(id);
        this.writes++;
      }else{
        if(key(this.pending)!==key(row.addresses))return null;
        this.pending=[];this.verifies++;
      }
    }
    return {...row,bytes:row.bytes.slice()};
  }
  get ready(){return this.family==='ESPHome'?this.stage>=4:this.family==='Benas09'&&this.stage>=6;}
}

// Reject oversized bursts in full, even when the prefix was valid.
export class Burst24 {
  constructor(onBurst){this.onBurst=onBurst;this.reset();}
  reset(){clearTimeout(this.timer);this.pending=[];this.invalid=false;}
  accept(bytes){
    clearTimeout(this.timer);
    if(this.pending.length+bytes.length>256)this.invalid=true;
    if(!this.invalid)this.pending.push(...bytes);
    this.timer=setTimeout(()=>this.finish(),28);
  }
  finish(){
    const raw=Uint8Array.from(this.pending),bad=this.invalid;
    this.reset();
    if(raw.length||bad)this.onBurst(raw,bad);
  }
}

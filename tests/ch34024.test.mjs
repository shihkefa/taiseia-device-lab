import test from 'node:test';
import assert from 'node:assert/strict';
import {Direct24,encode24,sample24,Burst24} from '../dist/ch34024.js';
import {FujitsuEngine,FUJITSU_GROUPS,initFujitsu,readFujitsu,writeFujitsu} from '../dist/fujitsu.js';

function receive(raw){
  const bits=[];
  for(const c of raw)bits.push(0,...Array.from({length:8},(_,i)=>c>>i&1),1);
  const bytes=[];
  for(let i=0;i+29<bits.length;i+=30){
    const center=n=>bits[i+Math.floor(5+(n+.5)*2.5)];
    assert.equal(center(0),1);assert.equal(center(9),0);
    let value=0;
    for(let k=0;k<8;k++)value|=(1-center(1+k))<<k;
    bytes.push(value);
  }
  return bytes;
}
test('all 256 bytes survive inverted 9600 bit-center sampling and both TX copies are complete',()=>{
  const all=Uint8Array.from({length:256},(_,i)=>i);
  const wire=encode24(all);
  const n=wire.length/2;
  assert.deepEqual(wire.slice(0,n),wire.slice(n));
  assert.deepEqual(receive(wire.slice(0,n)),[...all]);
  const engine=new FujitsuEngine();
  for(const group of Object.values(FUJITSU_GROUPS)){
    const frame=engine.handle(readFujitsu(group)).responses[0];
    assert.deepEqual(receive(encode24(frame,false)),[...frame]);
  }
});

test('reject unknown or out-of-order commands and distinguish every known single write',()=>{
  const session=new Direct24();
  function match(bytes){return session.match(sample24(bytes));}
  function accept(b){assert.deepEqual(match(b)?.bytes,b);}
  const first=writeFujitsu([[0x1000,1]]);
  assert.equal(match(first),null);assert.equal(match(initFujitsu(2)),null);
  accept(initFujitsu(1));accept(initFujitsu(2));
  assert.equal(match(readFujitsu(FUJITSU_GROUPS.A)),null);
  for(const key of ['init1','init2','init3','A'])accept(readFujitsu(FUJITSU_GROUPS[key]));
  assert.equal(session.family,'Benas09');assert(session.ready);
  for(const [id,values] of [
    [0x1001,[0,1,2,3,4]], [0x1002,Array.from({length:29},(_,i)=>160+i*5)],
    [0x1003,[0,2,5,8,11]],
    ...[0x1000,0x1011,0x1023,0x1100,0x1101,0x1102,0x1108,0x1120,0x1121,0x1144].map(id=>[id,[0,1]])
  ])for(const v of values){
    accept(writeFujitsu([[id,v]]));
    assert.equal(match(readFujitsu([id===0x1000?0x1001:0x1000])),null);
    accept(readFujitsu([id]));
  }
  assert.equal(session.writes,59);assert.equal(session.verifies,59);
  assert.equal(session.match(new Uint8Array(257)),null);
  assert.equal(session.match(Uint8Array.of(255,0,31)),null);
  accept(initFujitsu(1));assert.equal(session.ready,false);assert.equal(match(first),null);
});

test('oversize and cancelled USB transfers cannot replay their valid prefix',()=>{
  const seen=[];
  const stream=new Burst24((b,invalid)=>seen.push([b,invalid]));
  stream.accept(sample24(initFujitsu(1)));stream.accept(new Uint8Array(256));stream.finish();
  assert.equal(seen.length,1);assert(seen[0][1]);
  stream.accept(sample24(initFujitsu(2)));stream.reset();stream.finish();
  assert.equal(seen.length,1);
});

const c3cap=readFujitsu([0x130,0x131,0x142,0x143,0x150,0x151,0x152,0x153,0x170,0x171,0x193]);
const c3poll=readFujitsu([0x1000,0x1001,0x1002,0x1003,0x1011,0x1023,0x10a0,0x10a9,0x1033]);
test('C3 live samples: a queued power command may precede the first status poll after CAP',()=>{
  const link=new Direct24(),power=Buffer.from('fefefefefefefefefefece0e0e','hex'),
    verify=Buffer.from('f0fefefe3efefefe0ece00','hex');
  assert.equal(link.match(power),null);
  for(const cmd of [initFujitsu(1),initFujitsu(2)])assert(link.match(sample24(cmd)));
  assert.equal(link.match(power),null);
  assert(link.match(sample24(c3cap)));
  assert(!link.ready);
  assert.equal(link.match(verify),null);
  assert.deepEqual(link.match(power).bytes,writeFujitsu([[0x1000,1]]));
  assert.deepEqual(link.match(verify).bytes,readFujitsu([0x1000]));
  assert.deepEqual(link.match(verify).bytes,readFujitsu([0x1000]));
  assert.equal(link.verifies,1);
  assert(link.match(sample24(c3poll)));
  assert(link.ready);assert.equal(link.match(verify),null);
});

test('CH340 handles fragmented and successive requests without any timer firing',()=>{
  const link=new Direct24(),seen=[];
  const stream=new Burst24((raw,bad)=>seen.push(bad?null:link.match(raw)?.bytes),raw=>link.complete(raw));
  const commands=[initFujitsu(1),initFujitsu(2),c3cap,c3poll,writeFujitsu([[0x1001,4]]),
    writeFujitsu([[0x1000,1]]),readFujitsu([0x1001,0x1000]),c3poll];
  for(const [index,cmd] of commands.entries()){
    const bytes=sample24(cmd);
    for(const byte of bytes.slice(0,-1))stream.accept([byte]);
    assert.equal(seen.length,index);
    stream.accept(bytes.slice(-1));
    assert.deepEqual(seen[index],cmd);
  }
  const w=sample24(writeFujitsu([[0x1000,0]]));
  stream.accept([...w,...w]);stream.finish();
  assert.equal(seen.length,commands.length+1);assert(!seen.at(-1));
  stream.accept([...w,...new Uint8Array(256)]);stream.finish();
  assert.equal(seen.at(-1),null);assert.equal(link.writes,2);
});

test('delayed background timers discard incomplete input before the next request',()=>{
  const link=new Direct24(),seen=[];
  const stream=new Burst24((raw,bad)=>seen.push(bad?null:link.match(raw)?.name),raw=>link.complete(raw));
  stream.accept([0xfe,0xfe]);stream.last-=400;
  stream.accept(sample24(initFujitsu(1)));
  assert.deepEqual(seen,[null,'Init1']);
  stream.accept(sample24(initFujitsu(2)).slice(0,-1));
  stream.reset();stream.finish();assert.equal(seen.length,2);
});

test('C3 vane selector Swing is an ordered pair, preserves the fixed position and obeys capabilities',()=>{
  for(const [pos,direction] of [[0x1010,0x10a0],[0x1022,0x10a9]]){
    const engine=new FujitsuEngine(),link=new Direct24(),fixed=engine.value(pos);
    for(const cmd of [initFujitsu(1),initFujitsu(2),c3cap,c3poll])assert(link.match(sample24(cmd)));
    const request=writeFujitsu([[pos+1,0],[pos,32]]);
    assert(!engine.handle(writeFujitsu([[pos,32]])).accepted);
    assert(engine.handle(link.match(sample24(request)).bytes).accepted);
    assert.equal(engine.value(direction),32);assert.equal(engine.value(pos+1),1);
    assert.equal(engine.value(pos),fixed);
    assert(link.match(sample24(readFujitsu([pos+1,pos]))));
    engine.service(pos+1).enabled=false;
    assert(!engine.handle(request).accepted);
  }
});

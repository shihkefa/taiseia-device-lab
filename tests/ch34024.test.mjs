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

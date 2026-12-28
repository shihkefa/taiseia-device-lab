import test from 'node:test';
import assert from 'node:assert/strict';
import {DiscoveryParser, DiscoverySession, SERIAL_PRESETS} from '../dist/discovery.js';
import {SerialTransport} from '../dist/serial.js';
import {frame} from '../dist/protocol.js';
import {frameS21} from '../dist/s21.js';
import {connectCN105,queryCN105} from '../dist/cn105.js';
import {connectX50A,queryX50A} from '../dist/x50a.js';
import {FUJITSU_GROUPS,readFujitsu,FujitsuEngine} from '../dist/fujitsu.js';

// Fixed wire examples, independent of the implementation's frame builders.
const init1=Uint8Array.of(0,0,0,0,4,0,0,0,0,255,251);
const init2=Uint8Array.of(1,0,0,0,4,0,4,0,1,255,245);
const ack1=Uint8Array.of(0,0,0,0,1,1,255,253);
const ack2=Uint8Array.of(1,0,0,0,1,1,255,252);
const read=Uint8Array.of(3,0,0,0,4,0x10,0x02,0x10,0x03,255,211);
const write=Uint8Array.of(2,0,0,0,4,0x10,0x03,0,2,255,228);
const reply=Uint8Array.of(3,0,0,0,5,1,0x10,0x03,0,2,255,225);
const frames=events=>events.filter(e=>e.type==='frame').map(e=>e.bytes);

test('Fujitsu: same 9600 8N1 slot as TaiSEIA, without fictitious Web Serial inversion',()=>{
  assert.deepEqual(SERIAL_PRESETS.fujitsu,{baudRate:9600,dataBits:8,parity:'none',stopBits:1});
  assert.deepEqual(SERIAL_PRESETS.fujitsu,SERIAL_PRESETS.taiseia);
});

test('Fujitsu: every split, coalesced 00/01/02/03 and embedded S21 delimiter bytes',()=>{
  for(const protocol of ['auto','fujitsu'])for(const b of [init1,init2,read,write]){
    for(let i=1;i<b.length;i++){
      const p=new DiscoveryParser({protocol});
      assert.deepEqual(p.push(b.slice(0,i),0),[]);
      assert.equal(p.protocol,protocol);
      const events=p.push([...b.slice(i),...init1,...init2,...write,...read],5);
      assert.deepEqual(frames(events),[b,init1,init2,write,read]);
      assert.equal(events.length,5);
      assert.equal(p.protocol,'fujitsu');
      assert.equal(p.buffer.length,0);
    }
  }
});

test('Fujitsu: reject echo, restart notices, corrupt frames and stale tails as handshake evidence',()=>{
  const p=new DiscoveryParser(),s=new DiscoverySession();
  for(const b of [ack1,ack2,reply,Uint8Array.of(2,0,0,0,1,1,255,251),
    Uint8Array.of(254,0,0,0,1,2,254,254),Uint8Array.of(252,0,0,0,1,2,255,0)]){
    assert.deepEqual(frames(p.push(b,0)),[b]);
    assert.equal(s.observe('fujitsu',b,0).accepted,false);
    assert.equal(p.protocol,'auto');
  }
  for(const b of [init1,init2,read,write]){
    const corrupt=b.slice();corrupt[corrupt.length-1]^=1;
    assert.deepEqual(frames(p.push(corrupt,1)),[]);
    assert.equal(p.protocol,'auto');
  }
  p.push(init1.slice(0,7),10);
  assert(p.expire(311).some(e=>e.type==='error'));
  assert.equal(p.protocol,'auto');
  assert.equal(s.confirmedAt,null);
  assert.deepEqual(frames(p.push(init1,320)),[init1]);
});

test('Fujitsu: a noise byte before any request cannot swallow it, even ACK + write with coincidental TaiSEIA XOR',()=>{
  for(const b of [init1,init2,write,read])for(let noise=0;noise<256;noise++){
    const p=new DiscoveryParser();
    const events=[...p.push([noise,...b.slice(0,5)],0),...p.push(b.slice(5),1)];
    assert.deepEqual(frames(events),[b],`prefix ${noise} before ${b[0]}`);
    assert.equal(p.protocol,'fujitsu');
  }
});
test('Fujitsu: damaged lengths and interrupted competing protocols recover before the next valid initialization timeout',()=>{
  for(const prefix of [[3,0,0,0,255],[3,0,0,0,60,0x10],[2,0,0,0,120,0x10],[2,127],[252,66,1,48,5]]){
    const p=new DiscoveryParser();
    assert.deepEqual(frames(p.push([...prefix,...init1],0)),[init1],prefix.join(','));
    assert.equal(p.protocol,'fujitsu');
  }
});
test('Fujitsu: every truncated request before byte-at-a-time Init1 recovers without waiting for a stale timeout',()=>{
  for(const b of [init1,init2,write,...Object.values(FUJITSU_GROUPS).map(readFujitsu),connectCN105(),queryCN105(2),connectX50A(),queryX50A(0xca),frameS21('F1'),frame(0,0,65535)]){
    for(let i=1;i<b.length;i++){
      const p=new DiscoveryParser();
      const events=[...b.slice(0,i),...init1].flatMap((v,t)=>p.push([v],t));
      assert.deepEqual(frames(events),[init1],`truncated ${b[0]} at ${i}`);
      assert.equal(p.protocol,'fujitsu');
    }
  }
});
test('Fujitsu: all six read groups and their echoed responses survive byte-at-a-time transport without false detection',()=>{
  const engine=new FujitsuEngine();
  for(const addresses of Object.values(FUJITSU_GROUPS)){
    const b=readFujitsu(addresses),response=engine.handle(b).responses[0],p=new DiscoveryParser();
    assert.deepEqual(frames([...response].flatMap((v,i)=>p.push([v],i))),[response]);
    assert.equal(p.protocol,'auto');
    assert.deepEqual(frames([...b].flatMap((v,i)=>p.push([v],i+100))),[b]);
    assert.equal(p.protocol,'fujitsu');
  }
});
test('Fujitsu: legacy protocols survive noise, and fixed selection and locked sessions stay isolated',()=>{
  for(const [protocol,b] of [['taiseia',frame(0,0,65535)],['cn105',connectCN105()],['s21',frameS21('F1')],['x50a',connectX50A()]]){
    const p=new DiscoveryParser(),s=new DiscoverySession({protocol});
    assert.deepEqual(frames(p.push([0,1,3,...b],0)),[b]);
    assert.equal(p.protocol,protocol);
    assert(!p.push(init1,5).some(e=>e.protocol==='fujitsu'));
    assert.equal(s.observe('fujitsu',init1).accepted,false);
    p.reset('fujitsu');
    assert(!p.push(b,10).some(e=>e.type==='frame'&&e.protocol===protocol));
    p.reset();assert.deepEqual(frames(p.push(init1,11)),[init1]);
  }
});

test('Fujitsu: 00 ACK must precede 01 request, and only the associated successful second TX can confirm',()=>{
  const s=new DiscoverySession();
  assert.equal(s.observe('fujitsu',read,0).accepted,true);
  assert.equal(s.deviceBasis,'fujitsu-family');
  assert.equal(s.deviceId,'fujitsu');
  s.sent('fujitsu',read,reply,1);
  s.sent('fujitsu',init1,ack1,2);
  s.observe('fujitsu',init2,3);s.sent('fujitsu',init2,ack2,4);
  assert.equal(s.confirmedAt,null);
  s.observe('fujitsu',init1,5);s.observe('fujitsu',init2,6);
  s.sent('fujitsu',init1,ack1,7);s.sent('fujitsu',init2,ack2,8);
  assert.equal(s.confirmedAt,null);
  s.observe('fujitsu',init1,10);s.sent('fujitsu',init1,ack1,11);
  assert.equal(s.stage,'identity-sent');
  s.observe('fujitsu',init2,410);
  const bad=ack2.slice();bad[7]^=1;
  for(const b of [bad,ack1,init2])s.sent('fujitsu',init2,b,411);
  assert.equal(s.confirmedAt,null);
  s.sent('fujitsu',init2,ack2,412);
  assert.equal(s.confirmedAt,412);assert.equal(s.stage,'established');
  s.observe('fujitsu',init1,501);
  assert.equal(s.confirmedAt,null);
  s.sent('fujitsu',init1,ack1,502);
  s.observe('fujitsu',init2,10503);s.sent('fujitsu',init2,ack2,10504);
  assert.equal(s.confirmedAt,null);
  s.reset();s.sent('fujitsu',init2,ack2,10505);
  assert.equal(s.stage,'waiting');
});

test('Fujitsu: Web Serial queue does not report the handshake while either ACK write is pending',async t=>{
  const s=new DiscoverySession(),transport=new SerialTransport();
  t.after(()=>transport.disconnect());
  let release;
  const port={async open(){},async close(){},readable:new ReadableStream(),
    writable:new WritableStream({write:()=>new Promise(resolve=>{release=resolve;})})};
  await transport.connect(SERIAL_PRESETS.fujitsu,{requestPort:async()=>port});
  for(const [request,response] of [[init1,ack1],[init2,ack2]]){
    s.observe('fujitsu',request);
    const send=transport.send(response,0,b=>s.sent('fujitsu',request,b));
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(s.confirmedAt,null);
    release();assert(await send);
  }
  assert.equal(s.stage,'established');
});

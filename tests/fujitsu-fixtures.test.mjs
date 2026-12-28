import test from 'node:test';
import assert from 'node:assert/strict';
import {FujitsuEngine,FUJITSU_GROUPS} from '../dist/fujitsu.js';

// Independent wire fixtures for Benas09/FujitsuAC @ 96b4916.
// Init1/2 match TFSXW1Controller.cpp and test/host/test_tfsxw1_controller.cpp.
// The six queries were formed from the address lists in TFSXW1Controller.h
// (lines 257–349). They are synthetic requests, not hardware captures.
const bytes = text => Uint8Array.from(text.trim().split(/\s+/), s => parseInt(s,16));
const word = (data,at) => data[at]*256 + data[at+1];
const queries = {
  init1:'03 00 00 00 04 00 01 01 01 FF F5',
  init2:'03 00 00 00 1C 01 10 01 11 01 12 01 13 01 14 01 15 01 17 01 1A 01 1D 01 20 01 30 01 31 01 42 01 43 FE 0F',
  init3:'03 00 00 00 14 01 50 01 51 01 52 01 53 01 54 01 55 01 56 01 70 01 71 01 93 FC 25',
  A:'03 00 00 00 1A 10 00 10 01 10 02 10 03 10 10 10 11 10 A0 10 22 10 23 10 A9 10 31 10 33 10 34 FC C5',
  B:'03 00 00 00 26 11 00 11 01 11 02 11 03 11 04 11 05 11 06 11 07 11 08 11 09 11 20 11 21 11 44 12 00 12 01 12 02 12 03 12 04 11 41 FD 91',
  C:'03 00 00 00 18 14 00 14 01 14 02 14 03 14 04 14 05 14 06 14 0E 20 00 20 20 20 21 F0 01 FD 8F',
};

function checkWire(frame) {
  assert.equal(frame.length,frame[4]+7);
  assert.ok(frame.length<=128);
  const body = frame.slice(0,-2);
  assert.equal(body.reduce((sum,b)=>sum+b,0)+word(frame,body.length),65535);
}

function exchange(engine,request) {
  checkWire(request);
  const {accepted,responses,reason} = engine.handle(request);
  assert.equal(accepted,true,reason);
  assert.equal(responses.length,1);
  const reply=Uint8Array.from(responses[0]);
  checkWire(reply);
  return reply;
}

function handshake() {
  const engine = new FujitsuEngine();
  assert.deepEqual(exchange(engine,bytes('00 00 00 00 04 00 00 00 00 FF FB')),bytes('00 00 00 00 01 01 FF FD'));
  assert.deepEqual(exchange(engine,bytes('01 00 00 00 04 00 04 00 01 FF F5')),bytes('01 00 00 00 01 01 FF FC'));
  return engine;
}

function read(engine,request) {
  const n = request[4]/2;
  const reply = exchange(engine,request);
  assert.deepEqual([...reply.slice(0,6)],[3,0,0,0,4*n+1,1]);
  assert.equal(reply.length,8+4*n);
  const values = new Map();
  for (let i=0;i<n;i++) {
    const addr = word(request,5+2*i);
    assert.equal(word(reply,6+4*i),addr,'reply must preserve the requested register order');
    values.set(addr,word(reply,8+4*i));
  }
  return values;
}

// The controller checks precisely the written addresses before resuming B/C.
function writeAndVerify(engine,hex) {
  const request=bytes(hex);
  assert.deepEqual(exchange(engine,request),bytes('02 00 00 00 01 01 FF FB'));
  const readback=[3,0,0,0,request[4]/2];
  for(let i=5;i<request.length-2;i+=4)readback.push(request[i],request[i+1]);
  const checksum=readback.reduce((v,b)=>v-b,65535);
  const values=read(engine,Uint8Array.from([...readback,checksum>>8,checksum&255]));
  for(let i=5;i<request.length-2;i+=4)assert.equal(values.get(word(request,i)),word(request,i+2));
}

test('Fujitsu TFSXW1 handshake, three discovery queries and A/B/C preserve all 70 addresses in wire order',()=>{
  const engine=handshake(), seen=new Map();
  for(const [name,text] of Object.entries(queries)){
    const values=read(engine,bytes(text));
    assert.deepEqual([...values.keys()],[...FUJITSU_GROUPS[name]],name);
    for(const [addr,value] of values)seen.set(addr,value);
  }
  assert.equal(seen.size,70);
  for(const address of [0x0131,0x0143,0x0150,0x0151,0x0152,0x0153,0x0170,0x0171,0x0193])
    assert.equal(seen.get(address),1,address.toString(16));
  for(const address of [0x0130,0x0142])assert.ok(seen.get(address)>0);
});

test('Fujitsu setpoint is in tenths, high fan uses 0x0B, switching to automatic fan retains power',()=>{
  const engine=handshake();
  writeAndVerify(engine,'02 00 00 00 04 10 00 00 01 FF E8');
  writeAndVerify(engine,'02 00 00 00 04 10 01 00 01 FF E7');
  writeAndVerify(engine,'02 00 00 00 04 10 02 00 F5 FE F2');
  writeAndVerify(engine,'02 00 00 00 04 10 03 00 0B FF DB');
  assert.deepEqual([...read(engine,bytes(queries.A)).values()].slice(0,4),[1,1,245,11]);
  writeAndVerify(engine,'02 00 00 00 04 10 03 00 00 FF E6');
  assert.deepEqual([...read(engine,bytes(queries.A)).values()].slice(0,4),[1,1,245,0]);
  writeAndVerify(engine,'02 00 00 00 04 10 01 00 04 FF E4');
  writeAndVerify(engine,'02 00 00 00 04 10 02 00 A0 FF 47');
  writeAndVerify(engine,'02 00 00 00 04 10 02 01 2C FF BA');
});

test('Fujitsu two-register vane writes stop swing and update both setter and actual position',()=>{
  const engine=handshake();
  writeAndVerify(engine,'02 00 00 00 04 10 00 00 01 FF E8');
  writeAndVerify(engine,'02 00 00 00 04 10 11 00 01 FF D7');
  writeAndVerify(engine,'02 00 00 00 04 10 23 00 01 FF C5');
  writeAndVerify(engine,'02 00 00 00 08 10 11 00 00 10 10 00 04 FF B0');
  const vertical=read(engine,bytes(queries.A));
  assert.equal(vertical.get(0x10a0),4);
  assert.equal(vertical.get(0x1023),1);
  writeAndVerify(engine,'02 00 00 00 08 10 23 00 00 10 22 00 03 FF 8D');
  const values=read(engine,bytes(queries.A));
  assert.deepEqual([0x1010,0x1011,0x10a0,0x1022,0x1023,0x10a9].map(a=>values.get(a)),[4,0,4,3,0,3]);
});

test('Fujitsu coil dry wire examples from DummyUnit.cpp lines 312–314 are reflected in frame B',()=>{
  const engine=handshake();
  writeAndVerify(engine,'02 00 00 00 04 11 44 00 01 FF A3');
  assert.equal(read(engine,bytes(queries.B)).get(0x1144),1);
  writeAndVerify(engine,'02 00 00 00 04 11 44 00 00 FF A4');
  assert.equal(read(engine,bytes(queries.B)).get(0x1144),0);
});

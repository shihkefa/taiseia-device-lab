import test from 'node:test';
import assert from 'node:assert/strict';
import {FujitsuEngine, FUJITSU_GROUPS, FUJITSU_PROFILE, readFujitsu, writeFujitsu, initFujitsu,
        isFujitsuRequest, isFujitsuResponse, inspectFujitsu, checksumFujitsu, checkFujitsu,validateFujitsuProfile} from '../dist/fujitsu.js';

test('Fujitsu: broken headers, alternate Init2, responses and mixed illegal batches cannot change device state',()=>{
  const e=new FujitsuEngine(),saved=structuredClone(e.profile);
  const alternate=initFujitsu(2);
  alternate[8]=3;alternate[10]=checksumFujitsu(alternate.slice(0,-2))&255;
  assert.ok(checkFujitsu(alternate));assert.ok(!isFujitsuRequest(alternate));
  const corrupt=writeFujitsu([[0x1000,1]]);corrupt[8]=0;
  const bad=[alternate,corrupt,e.handle(initFujitsu()).responses[0],readFujitsu([0xdead])];
  for(const pair of [[0x1000,0],[0x1033,7000],[0x1001,5],[0x1003,3],[0x1002,241],[0x1002,170],[0xffff,0]])
    bad.push(writeFujitsu([[0x1000,1],pair]));
  bad.push(writeFujitsu([[0x1000,1],[0x1002,240],[0x1001,3]]));
  for(const bytes of bad){
    const result=e.handle(bytes);assert.equal(result.accepted,false);assert.deepEqual(result.responses,[]);
    assert.deepEqual(e.profile,saved);
  }
  assert.equal(e.handle(writeFujitsu([[0x1002,165],[0x1001,4]])).accepted,true);
});

test('Fujitsu: all 70 addresses fit the declared reads; 128 byte reply limit, sensors and decimal points',()=>{
  const e=new FujitsuEngine(),addresses=Object.values(FUJITSU_GROUPS).flat();
  assert.equal(new Set(addresses).size,70);
  const long=e.handle(readFujitsu(addresses.slice(0,30))).responses[0];
  assert.equal(long.length,128);assert.ok(isFujitsuResponse(long));
  assert.throws(()=>readFujitsu(addresses.slice(0,31)));
  assert.throws(()=>writeFujitsu([]));assert.throws(()=>readFujitsu([-1]));
  e.service(0x1033).raw=0x1b71;e.service(0x2020).raw=4650;
  const [b]=e.handle(readFujitsu([0x1033,0x2020])).responses;
  const fields=inspectFujitsu(b).fields;
  assert.equal(fields.find(s=>s.label==='室內溫度').value,'20 °C');
  assert.equal(fields.find(s=>s.label==='室外溫度').value,'-3.75 °C');
  e.service(0x1033).raw=65535;
  assert.equal(e.value(0x1033),65535);
});

test('Fujitsu: toggling optional features affects capability, readback and writes, never trusts imported access flags',()=>{
  const p=structuredClone(FUJITSU_PROFILE);
  p.services.find(s=>s.id===0x1033).writable=true;
  for(const s of p.services)if(s.cap)s.enabled=false;
  const e=new FujitsuEngine(p);
  assert.equal(e.service(0x1033).writable,false);
  for(const s of p.services.filter(s=>s.cap)){
    assert.equal(e.value(s.cap),0);assert.equal(e.value(s.id),65535);
    assert.equal(e.handle(writeFujitsu([[s.id,1]])).accepted,false);
  }
  assert.equal(e.value(0x10a9),65535);assert.equal(e.value(0x10a0),65535);
  p.services[0].enabled=false;assert.throws(()=>validateFujitsuProfile(p));
  assert.throws(()=>validateFujitsuProfile({...FUJITSU_PROFILE,replyDelay:-1}));
});

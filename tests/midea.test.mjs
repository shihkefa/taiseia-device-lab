import test from 'node:test';
import assert from 'node:assert/strict';
import {hex,frame} from '../dist/protocol.js';
import {DiscoveryParser,DiscoverySession} from '../dist/discovery.js';
import {initFujitsu} from '../dist/fujitsu.js';
import {MIDEA_PROFILE,MideaEngine,checkMidea,isMideaRequest,isMideaResponse,inspectMidea,
  displayMideaValue,validateMideaProfile,mideaQuick,mideaDemo,matchesMideaResponse,crcMidea} from '../dist/midea.js';

// Literal bus vectors, independent of the encoder. References in docs/midea.md.
const bytes=s=>Uint8Array.from(s.split(' '),n=>parseInt(n,16));
// MideaUART #8 and esphome/issues #3880.
const caps=bytes('AA 0E AC A2 00 00 00 00 00 03 B5 01 11 8E 4C');
const capsReply=bytes('AA 29 AC 00 00 00 00 00 03 03 B5 07 12 02 01 01 13 02 01 01 14 02 01 01 15 02 01 01 16 02 01 01 17 02 01 00 1A 02 01 01 DE DB');
const read=bytes('AA 21 AC 8D 00 00 00 00 03 03 41 81 00 FF 03 FF 00 02 00 00 00 00 00 00 00 00 00 00 00 00 03 89 27 28');
const status=bytes('AA 22 AC 00 00 00 00 00 03 03 C0 01 89 66 7F 7F 00 30 00 00 00 6D 3C 00 00 00 00 00 00 00 00 00 27 1F 5F');
// esphome/esphome #18901, #19316.
const set=bytes('AA 23 AC 8F 00 00 00 00 03 02 40 03 46 50 7F 7F 00 30 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 30 66');
const setReply=bytes('AA 22 AC 00 00 00 00 00 03 02 C0 01 46 50 7F 7F 00 30 00 00 00 62 73 00 00 00 00 00 00 00 00 00 00 8B 48');
const powerOn=bytes('AA 23 AC 8F 00 00 00 00 02 02 40 43 AA 66 7F 7F 00 3C 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 24 AD');
const powerOff=bytes('AA 23 AC 8F 00 00 00 00 02 02 40 42 AA 66 7F 7F 00 3C 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 B6 1C');
// MideaUART #34 request and independently reported C1 reply from esphome/issues #6232.
const group4=bytes('AA 22 AC 8E 00 00 00 00 00 03 41 21 01 44 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 04 05 28 C9');
const energy35=bytes('AA 1F AC 00 00 00 00 00 03 03 C1 21 01 44 00 00 00 35 00 00 00 00 00 00 00 00 00 00 00 00 BB 18');

const profile=options=>({...structuredClone(MIDEA_PROFILE),...options});
function repair(frame,includeCRC=true){
  if(includeCRC)frame[frame.length-2]=crcMidea(frame.slice(10,-2));
  frame[frame.length-1]=(-frame.slice(1,-1).reduce((sum,n)=>sum+n,0))&255;
  return frame;
}
test('MideaUART captured B5, 41 81, 40 and C1 vectors validate CRC and outer checksum, requests do not loop back',()=>{
  for(const [req,res] of [[caps,capsReply],[read,status],[set,setReply],[group4,energy35]]){
    assert(isMideaRequest(req));assert(!isMideaResponse(req));
    assert(!isMideaRequest(res));assert(isMideaResponse(res));assert(matchesMideaResponse(req,res));
    assert(!matchesMideaResponse(res,req));
    assert.deepEqual(new MideaEngine().handle(res).responses,[]);
    for(const b of [req,res]){
      const d=inspectMidea(b);
      assert(d.checksum.valid);assert.equal(d.checksum.expected,b.at(-1));assert.equal(d.checksum.expectedCRC,b.at(-2));
      for(const f of d.fields)assert.equal(f.raw,hex(b.slice(f.offset,f.offset+f.length)));
    }
  }
  assert(!matchesMideaResponse(set,status));assert(!matchesMideaResponse(caps,status));
  assert(!matchesMideaResponse(read,capsReply));assert(!matchesMideaResponse(read,setReply));
});
test('MideaUART protocol 03 reproduces real C0 replies byte for byte when probe readings and state match',()=>{
  const unit=new MideaEngine();
  unit.service(5).raw=0x62;unit.service(6).raw=0x73;
  assert.deepEqual(unit.handle(set).responses,[setReply]);
  assert.deepEqual(unit.services.slice(0,5).map(s=>s.raw),[1,2,80,44,0]);
  unit.service(5).raw=0x6d;unit.service(6).raw=0x3c;
  unit.service(1).raw=4;unit.service(2).raw=102;unit.service(3).raw=50;
  assert.deepEqual(unit.handle(read).responses,[status]);
  assert(unit.handle(powerOn).accepted);assert.equal(unit.service(0).raw,1);assert.equal(unit.service(1).raw,5);
  assert(unit.handle(powerOff).accepted);assert.equal(unit.service(0).raw,0);
  assert(!unit.services.some(s=>s.name.includes('蜂鳴器')));
});
test('Midea B5 advertises two TLV pages and a configured no-B5 unit still supports read/write',()=>{
  const u=new MideaEngine(),[first,second]=mideaDemo();
  assert.deepEqual(first,caps);
  for(const [req,more] of [[first,1],[second,0]]){
    const [res]=u.handle(req).responses;
    assert(isMideaResponse(res));assert.equal(res[10],0xb5);
    let i=12;
    for(let n=0;n<res[11];n++)i+=3+res[i+2];
    assert.equal(res[i],more);assert.equal(i,res.length-4);
  }
  const off=new MideaEngine(profile({capabilities:false}));
  assert(!off.handle(caps).accepted);
  assert(mideaDemo(off.profile).every(b=>b[10]!==0xb5&&off.handle(b).accepted));
});
test('Midea SYNC and PortaSplit 41 21 00 FF short query, write, readback, restricted swing and frost field',()=>{
  const standard=new MideaEngine(profile({syncMode:'standard'}));
  for(const [before,after] of [[0,0],[3,0],[12,12],[15,12]]){
    const p=profile({syncMode:'portasplit'});p.services[4].raw=before;
    const unit=new MideaEngine(p);
    assert.deepEqual(Object.keys(unit.service(4).enum),['0','12']);assert.equal(unit.service(4).raw,after);
    assert(!unit.handle(read).accepted);
    const [initial,more,q1,q2,write,q3]=mideaDemo(unit.profile);
    assert.equal(hex(q1),'AA 17 AC 00 00 00 00 00 00 03 41 21 00 FF 03 FF 00 02 00 00 00 01 A9 2B');
    for(const req of [initial,more,q1,q2,write,q3]){
      assert(!standard.handle(req).accepted);assert.equal(req[3],0);
      const result=unit.handle(req);
      assert(result.accepted);assert(matchesMideaResponse(req,result.responses[0]));
    }
    assert.deepEqual(unit.services.slice(0,5).map(s=>s.raw),[1,2,60,49,12]);
    const frost=write.slice();frost[12]=0x89;frost[28]=13;frost[32]=0x80;
    assert.equal(unit.handle(repair(frost)).responses[0][31],0x80);
    const invalid=write.slice();invalid[17]=0x33;
    assert(!unit.handle(repair(invalid)).accepted);
  }
});
test('Midea control, 16–30 °C half degrees including alternate write, all modes, fans and swing axes',()=>{
  const unit=new MideaEngine();
  for(let n=32;n<=60;n++){
    const cmd=set.slice();
    cmd[12]=0x40|Math.max(1,(n>>1)-16)|(n&1)<<4;cmd[28]=(n>>1)-12;
    const [r]=unit.handle(repair(cmd)).responses;
    assert.equal(16+(r[12]&15)+(r[12]&16?0.5:0),n/2);
    assert.equal(unit.service(3).raw,n);
  }
  for(const mode of [1,2,3,4,5])for(const fan of [20,30,40,50,60,80,100,102])for(const swing of [0,3,12,15]){
    const cmd=set.slice();cmd[12]=mode<<5|10;cmd[13]=fan;cmd[17]=0x30|swing;
    const [r]=unit.handle(repair(cmd)).responses;
    assert.equal(r[12]>>5,mode);assert.equal(r[13],fan);assert.equal(r[17]&15,swing);
  }
  const eco=set.slice();eco[19]=0x80;
  assert.equal(unit.handle(repair(eco)).responses[0][19],0x10);
  for(const [name,b] of mideaQuick())assert(unit.handle(b).accepted,name);
});
test('Midea C1 BCD opt-in returns four packed bytes only for accumulated energy, including raw 65535',()=>{
  const unit=new MideaEngine(profile({energyMode:'bcd'})),off=new MideaEngine();
  assert(!off.service(11).enabled);assert(!off.handle(group4).accepted);assert(unit.service(11).enabled);
  assert(!unit.services.some(s=>s.unit==='W'));
  for(const [raw,s,wire] of [[0,'0 kWh','00 00 00 00'],[35,'0.35 kWh','00 00 00 35'],[65535,'655.35 kWh','00 06 55 35'],[12345678,'123456.78 kWh','12 34 56 78'],[99999999,'999999.99 kWh','99 99 99 99']]){
    const field=unit.service(11);field.raw=raw;
    const [r]=unit.handle(group4).responses;
    assert.equal(displayMideaValue(field,raw),s);assert.equal(hex(r.slice(14,18)),wire);
    assert.equal(r.slice(26,29).reduce((a,n)=>a+n,0),0);
    assert.equal(inspectMidea(r).fields.find(f=>f.offset===14).value,(raw/100).toFixed(2)+' kWh');
    if(raw===35){
      // #34 used protocol 00. Select protocol 03 to match #6232's header.
      const req=group4.slice();req[8]=3;
      assert.deepEqual(unit.handle(repair(req)).responses,[energy35]);
    }
  }
  const binary=energy35.slice();binary[17]=0xe7;
  assert(!inspectMidea(repair(binary)).summary.includes('kWh'));
});
test('Midea rejects bad CRC even with repaired outer checksum, unsupported requests, bad values or profiles atomically',()=>{
  const unit=new MideaEngine(),before=structuredClone(unit.profile);
  const bad=set.slice();bad[11]^=1;
  assert(!checkMidea(repair(bad,false)));assert.match(inspectMidea(bad).warnings.join(' '),/CRC/);
  assert(!unit.handle(bad).accepted);
  for(let i=0;i<set.length;i++){
    const broken=set.slice();broken[i]^=1;assert(!unit.handle(broken).accepted);
    assert(!unit.handle(set.slice(0,i)).accepted);
  }
  for(const [at,value] of [[2,0xad],[3,5],[9,3],[10,0x44],[12,0xff],[13,0],[17,0x36],[28,31]]){
    const broken=set.slice();broken[at]=value;
    assert(!unit.handle(repair(broken)).accepted);
  }
  for(const options of [{syncMode:'bad'},{capabilities:1},{energyMode:'maybe'},{replyDelay:2001},{services:[]}])
    assert.throws(()=>validateMideaProfile(profile(options)));
  assert.deepEqual(unit.profile,before);
});

test('a CRC-correct status with invalid control fields cannot establish a Midea exchange',()=>{
  for(const [i,v] of [[12,0xff],[13,0],[17,0x36]]){
    const bad=status.slice();bad[i]=v;repair(bad);
    assert.ok(checkMidea(bad));assert.equal(matchesMideaResponse(read,bad),false);
    assert.ok(inspectMidea(bad).warnings.length);
  }
});

test('Midea 40 field errors are visible in passive analysis without creating a discovery candidate',()=>{
  const portable=mideaDemo(profile({syncMode:'portasplit'}))[4];
  const engine=new MideaEngine(),before=structuredClone(engine.profile);
  for(const [sample,offset,value,reason] of [
    [set,12,0xe6,'運轉模式'],[set,13,0,'風速'],[set,17,0x36,'擺風'],
    [set,12,0x4f,'目標溫度'],[set,28,0x1f,'目標溫度'],
    [portable,11,1,'控制來源'],[portable,17,0x33,'上下擺風']
  ]){
    const b=sample.slice();b[offset]=value;repair(b);
    assert.ok(checkMidea(b));
    assert.equal(isMideaRequest(b),false);
    assert.equal(matchesMideaResponse(b,setReply),false);
    const reply=engine.handle(b);
    assert.equal(reply.accepted,false);assert.deepEqual(reply.responses,[]);
    assert.ok(reply.reason.includes(reason));assert.deepEqual(engine.profile,before);
    const detail=inspectMidea(b);
    assert.ok(detail.checksum.valid);assert.match(detail.summary,/40 控制/);
    assert.ok(detail.warnings.some(x=>x.includes(reason)));
    assert.ok(detail.fields.some(f=>f.offset===offset&&f.raw===hex([value])));
    const parser=new DiscoveryParser(),session=new DiscoverySession({parser});
    parser.push(b,0);
    assert.equal(parser.protocol,'auto');assert.equal(session.observe('midea',b,0).accepted,false);
    assert.equal(session.candidate,false);assert.equal(session.protocol,null);
  }
});
test('rejected Midea controls leave the shared UART available for TaiSEIA, Fujitsu or a subsequent valid Midea request',()=>{
  const b=set.slice();b[13]=0;repair(b);
  for(const [family,q] of [['taiseia',frame(0,0,65535)],['fujitsu',initFujitsu(1)],['midea',read]]){
    for(let i=0;i<=q.length;i++){
      const parser=new DiscoveryParser();
      const events=[...parser.push([...b,...q.slice(0,i)],0),...parser.push(q.slice(i),1)];
      assert.equal(parser.protocol,family);
      assert.deepEqual(events.filter(x=>x.type==='frame'&&x.protocol===family).at(-1)?.bytes,q);
    }
  }
});

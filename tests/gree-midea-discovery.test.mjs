import test from 'node:test';
import assert from 'node:assert/strict';
import {DiscoveryParser,DiscoverySession,SERIAL_PRESETS} from '../dist/discovery.js';
import {GreeEngine,greeDemo,greeQuick,GREE_PROFILE} from '../dist/gree.js';
import {MideaEngine,mideaDemo,MIDEA_PROFILE,checksumMidea} from '../dist/midea.js';
import {connectX50A,queryX50A} from '../dist/x50a.js';
import {connectCN105,queryCN105} from '../dist/cn105.js';
import {initFujitsu,readFujitsu,FUJITSU_GROUPS} from '../dist/fujitsu.js';
import {frameS21} from '../dist/s21.js';
import {frame} from '../dist/protocol.js';

const gree=greeDemo(),midea=mideaDemo({...MIDEA_PROFILE,capabilities:false});
const ax={...GREE_PROFILE,variant:'cs532ax31'};
const portable={...MIDEA_PROFILE,syncMode:'portasplit',capabilities:false};
const families=[
  ['gree',GreeEngine,gree,GREE_PROFILE],
  ['gree',GreeEngine,greeDemo(ax),ax],
  ['midea',MideaEngine,midea,MIDEA_PROFILE],
  ['midea',MideaEngine,mideaDemo(portable),portable]
];
const legacy=[frame(0,0,65535),frameS21('F1'),connectX50A(),queryX50A(0xca),
  connectCN105(),queryCN105(2),initFujitsu(1),readFujitsu(FUJITSU_GROUPS.B)];
const frames=events=>events.filter(e=>e.type==='frame').map(e=>e.bytes);
const concat=packets=>packets.flatMap(b=>Array.from(b));
const corrupt=b=>{const bad=b.slice();bad[bad.length-1]^=1;return bad;};

test('Gree 4800 8E1 and Midea 9600 8N1 share only the intended serial slots',()=>{
  assert.deepEqual(SERIAL_PRESETS.gree,{baudRate:4800,dataBits:8,parity:'even',stopBits:1});
  assert.deepEqual(SERIAL_PRESETS.midea,SERIAL_PRESETS.taiseia);
  assert.deepEqual(SERIAL_PRESETS.midea,{baudRate:9600,dataBits:8,parity:'none',stopBits:1});
});

for(const [protocol,Engine,commands,profile] of families){
  const label=protocol+' '+(profile.variant??profile.syncMode);
  const [q1,q2,write]=commands;
  test(label+': every split, concatenation, byte-at-a-time I/O and valid response echoes',()=>{
    const engine=new Engine(profile);
    for(const request of commands){
      const result=engine.handle(request);
      assert.equal(result.accepted,true);
      const [response]=result.responses;
      const echo=new DiscoveryParser();
      assert.deepEqual(frames([...response].flatMap((v,i)=>echo.push([v],i))),[response]);
      assert.equal(echo.protocol,'auto');
      assert.equal(new DiscoverySession().observe(protocol,response).accepted,false);
      for(let i=1;i<request.length;i++){
        const p=new DiscoveryParser();
        assert.deepEqual(p.push(request.slice(0,i),0),[]);
        assert.equal(p.protocol,'auto');
        assert.deepEqual(frames(p.push([...request.slice(i),...q1,...q2],1)),[request,q1,q2]);
        assert.equal(p.protocol,protocol);
      }
    }
  });
  test(label+': corrupt checksums, any one-byte prefix and interrupted headers resynchronize',()=>{
    for(const request of [q1,write]){
      const p=new DiscoveryParser();
      assert.deepEqual(frames(p.push(corrupt(request),0)),[]);
      assert.equal(p.protocol,'auto');
      assert.deepEqual(frames(p.push(request,1)),[request]);
      for(let v=0;v<=255;v++){
        const d=new DiscoveryParser();
        assert.deepEqual(frames(d.push([v,...request],0)),[request],'prefix '+v);
      }
    }
    for(const prefix of [...legacy,gree[0],midea[0]]){
      for(let i=1;i<prefix.length;i++){
        const p=new DiscoveryParser();
        const events=[...prefix.slice(0,i),...q1].flatMap((v,t)=>p.push([v],t));
        assert.deepEqual(frames(events),[q1],`truncated ${prefix[0]} at ${i}`);
      }
    }
  });
  test(label+': only two correctly matched, actually sent responses lock the parser',()=>{
    const engine=new Engine(profile),parser=new DiscoveryParser(),s=new DiscoverySession({parser});
    const [a,b]=frames(parser.push(concat([q1,q2]),0));
    const replyA=engine.handle(a).responses[0],replyB=engine.handle(b).responses[0];
    s.sent(protocol,a,replyA,1);
    assert.equal(s.stage,'waiting');
    assert.equal(s.observe(protocol,a,2).accepted,true);
    assert.equal(s.deviceBasis,protocol+'-family');
    assert.equal(s.deviceId,protocol);
    s.observe(protocol,b,3);
    assert.equal(s.candidate,true);
    assert.equal(s.stage,'detected');
    s.sent(protocol,a,replyA,4);
    s.sent(protocol,a,replyA,5);
    assert.equal(s.stage,'responding');
    s.sent(protocol,b,corrupt(replyB),6);
    s.sent(protocol,b,b,7);
    if(protocol==='midea')s.sent(protocol,b,replyA,8);
    assert.equal(s.confirmedAt,null);
    s.sent(protocol,b,replyB,9);
    assert.equal(s.stage,'established');
    assert.equal(s.candidate,false);
    assert.equal(s.confirmedAt,9);
    parser.expire(20000);s.expire(20000);
    assert.equal(parser.protocol,protocol);assert.equal(s.protocol,protocol);
    assert.equal(s.observe('taiseia',legacy[0],20001).accepted,false);
  });
  test(label+': a single write stays provisional; timeout discards delayed TX and restores automatic discovery',()=>{
    const engine=new Engine(profile),parser=new DiscoveryParser(),s=new DiscoverySession({parser});
    const [w]=frames(parser.push(write,0));
    s.observe(protocol,w,1);s.sent(protocol,w,engine.handle(w).responses[0],10);
    assert.equal(s.candidate,true);assert.equal(s.confirmedAt,null);
    const [q]=frames(parser.push(q1,100));
    s.observe(protocol,q,100);
    s.sent(protocol,q,engine.handle(q).responses[0],10001);
    assert.equal(s.protocol,null);assert.equal(parser.protocol,'auto');
    const [x]=frames(parser.push(connectX50A(),10002));
    assert.equal(s.observe('x50a',x,10003).accepted,true);
  });
  test(label+': a manual protocol never becomes auto after the evidence window expires',()=>{
    const parser=new DiscoveryParser({protocol}),s=new DiscoverySession({parser,protocol});
    const [q]=frames(parser.push(q1,0));
    s.observe(protocol,q,0);
    parser.expire(10000);assert(s.expire(10000));
    assert.equal(s.stage,'waiting');assert.equal(parser.protocol,protocol);
    assert.equal(s.observe('taiseia',legacy[0],10001).accepted,false);
  });
}

test('Midea: a valid outer sum with invalid CRC-8 never selects a protocol or triggers a response',()=>{
  const b=midea[0].slice();b[b.length-2]^=1;b[b.length-1]=checksumMidea(b.slice(1,-1));
  const p=new DiscoveryParser();
  assert.deepEqual(frames(p.push(b)),[]);
  assert.equal(p.protocol,'auto');
  assert.equal(new DiscoverySession().observe('midea',b).accepted,false);
  assert.deepEqual(frames(p.push(midea[0])),[midea[0]]);
});
test('Gree startup commands and Midea capability probes are visible but never count as status replies',()=>{
  for(const [protocol,engine,packets] of [
    ['gree',new GreeEngine(ax),greeQuick(ax).slice(-3).map(([,b])=>b)],
    ['midea',new MideaEngine(),mideaDemo().slice(0,2)]
  ]){
    const parser=new DiscoveryParser(),s=new DiscoverySession({parser});
    const events=parser.push(concat(packets),0);
    assert.deepEqual(frames(events),packets);
    for(const b of frames(events)){
      assert.equal(s.observe(protocol,b,1).accepted,true);
      const reply=engine.handle(b);
      assert.equal(reply.accepted,true);
      s.sent(protocol,b,reply.responses[0],2);
      assert.equal(s.stage,'detected');
      assert.equal(s.candidate,true);
    }
    assert.equal(s.confirmedAt,null);
    assert.equal(s.expire(10000),true);
    assert.equal(parser.protocol,'auto');
  }
});

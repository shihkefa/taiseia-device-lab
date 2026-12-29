import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {MhiLink,MHI_DEFAULT,encodeMhiState,decodeMhiState,mhiStatus,mhiCommand,parseMhiFrame} from '../dist/mhi.js';
const {status,replies}=JSON.parse(readFileSync(new URL('mhi-vectors.json',import.meta.url)));
const hex=b=>Buffer.from(b).toString('hex').toUpperCase();
function stateOf({id,hex,bytes,...state},length='auto'){return {...state,length};}
const reply=id=>replies.find(r=>r.id===id);
function line(r,seq,rx=r.hex,length='auto'){
  const a=status.find(s=>s.id===r.statusId),s={...stateOf(a,length),...r.changes};
  return 'MHI1 F '+seq+' '+encodeMhiState(s)+' '+a.hex+' '+rx;
}
test('MHI status generator exactly matches C6-verified short and long status fixtures',()=>{
  for(const st of status){
    const state=stateOf(st,String(st.bytes));
    assert.deepEqual(decodeMhiState(encodeMhiState(state)),state);
    assert.equal(hex(mhiStatus(state,st.bytes)),st.hex);
  }
});
test('MHI controller replies decoded from the C6 command generator have exact set flags',()=>{
  for(const r of replies){
    assert.deepEqual(mhiCommand(Buffer.from(r.hex,'hex')),r.changes,r.id);
    assert.deepEqual(parseMhiFrame(line(r,1)).patch,r.changes,r.id);
    for(let i=0;i<r.bytes;i++){
      const corrupt=Buffer.from(r.hex,'hex');corrupt[i]^=1;
      assert.equal(mhiCommand(corrupt),null);
    }
  }
});
test('USB input rejects mismatched, corrupt or out-of-range data',()=>{
  const msg=line(reply('idle-20-1'),1);
  for(const invalid of [msg+'F',msg.replace('6C80','6C81'),msg.replace('MHI1','MHI2'),msg.replace(' 0102',' 0104')])
    assert.throws(()=>parseMhiFrame(invalid));
  for(const patch of [{room:48.25},{mode:5},{fan:5},{target:15.5},{target:23.25},{horizontal:true,length:'20'}])
    assert.throws(()=>encodeMhiState({...MHI_DEFAULT,...patch}));
});
function harness({identify=true}={}){
  let now=0,transport,active=false;
  const sent=[],logs=[];
  const link=new MhiLink({now:()=>now,timeout:100,onLog:e=>logs.push(e),transportFactory:callbacks=>{
    const port=transport={
      connected:false,
      async connect(opts){assert.equal(opts.baudRate,115200);this.connected=true;return true;},
      async disconnect(){this.connected=false;callbacks.onState(false);},
      receive(s){for(const c of new TextEncoder().encode(s+'\n'))callbacks.onData([c]);},
      async send(bytes){
        const m=new TextDecoder().decode(bytes).trimEnd();sent.push(m);
        if(m==='MHI1 HELLO')this.receive(identify?'ROM\r\nMHI1 ID C3 1.0.0':'MHI1 ID C6 1.0.0');
        else if(m.startsWith('MHI1 GO ')){active=true;this.receive('MHI1 OK GO');}
        else if(m.startsWith('MHI1 SET '))this.receive('MHI1 OK SET');
        else if(m==='MHI1 STOP'){active=false;this.receive('MHI1 OK STOP');}
        else if(m==='MHI1 PING')this.receive('MHI1 PONG '+(active?'RUN':'IDLE'));
        else assert.fail(m);
        return true;
      }
    };return port;
  }});
  return {link,logs,sent,input:s=>transport.receive(s),advance:ms=>{now+=ms;link.heartbeat();}};
}
test('USB requires bridge identity and a separate explicit start. Demo never opens hardware',async()=>{
  const {link,sent}=harness({identify:false});
  link.demo();assert.equal(link.snapshot.phase,'demo');
  await link.set({length:'20'});assert.equal(link.snapshot.bytes,20);
  assert.equal(link.snapshot.handshake,false);assert.deepEqual(sent,[]);
  await link.disconnect();
  await assert.rejects(link.connect(),/逾時/);
  assert.deepEqual(sent,['MHI1 HELLO']);assert.equal(link.snapshot.phase,'idle');
});
test('negotiation, noise and replay do not establish a handshake. Three fresh valid replies do',async t=>{
  const {link,input,sent,logs,advance}=harness();t.after(()=>link.disconnect());
  await link.connect();
  assert.deepEqual(sent,['MHI1 HELLO']);assert.equal(link.snapshot.phase,'ready');
  await link.start();assert.equal(sent[1],'MHI1 GO 01020730A5000000');
  input('X'.repeat(230));
  const announce=replies.find(r=>r.bytes===20&&r.hex.startsWith('AA'));
  for(let n=1;n<5;n++)input(line(announce,n));
  assert.equal(link.snapshot.valid,0);
  const idle=reply('idle-33-1');
  for(const seq of [5,6,6,6])input(line(idle,seq));
  assert.equal(link.snapshot.handshake,false);
  input(line(idle,7));assert.equal(link.snapshot.handshake,true);
  input(line(reply('temperature-33-1'),8));input(line(reply('temperature-33-2'),9));
  assert.equal(link.snapshot.state.target,24.5);
  assert.equal(logs.filter(e=>e.kind==='command').length,1);
  input(line(idle,10,'FF'.repeat(33)));assert.equal(link.snapshot.handshake,false);
  for(const seq of [11,12,13])input(line(idle,seq));
  assert.equal(link.snapshot.handshake,true);
  advance(900);assert.equal(link.snapshot.handshake,false);
  await link.set({target:18});assert.match(sent.at(-1),/^MHI1 SET 08/);
  await link.set({length:'20'});assert.match(sent.at(-1),/^MHI1 SET C0/);
  assert.equal(link.snapshot.state.horizontal,false);
  await link.stop();assert.equal(link.snapshot.phase,'ready');
  input(line(idle,14));assert.equal(link.snapshot.total,0);
  await link.disconnect();assert.equal(sent.at(-1),'MHI1 STOP');
});
test('missed frames reset confirmation, and USB watchdog timeout closes a running session',async t=>{
  const {link,input,advance}=harness();t.after(()=>link.disconnect());
  await link.connect();await link.start();
  for(const seq of [1,2,4])input(line(reply('idle-20-1'),seq));
  assert.equal(link.snapshot.valid,1);
  advance(2800);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(link.snapshot.phase,'idle');assert.match(link.snapshot.error,/逾時/);
});

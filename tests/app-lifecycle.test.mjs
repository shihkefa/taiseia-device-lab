import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {connectCN105,queryCN105,sampleSetCN105,CN105_PROFILE} from '../dist/cn105.js';
import {hex,frame} from '../dist/protocol.js';
import {PROFILES} from '../dist/catalog.js';
import {translateCapture} from '../dist/translator.js';
import {connectX50A,queryX50A,sampleSetX50A,sampleFanX50A} from '../dist/x50a.js';

let instance=0;
const appUrl=new URL('../dist/app.js',import.meta.url);
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function deferred() {
  let resolve,reject;
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}

// The app is exercised through its event handlers, rendered text, Web Serial
// streams and existing read-only inspection tool. No private app state is exposed.
async function appHarness(context,{holdOpen=false,mockClock=false,writeGate=null}={}) {
  const elements=new Map(),tools=new Map(),originals=new Map(),connections=[];
  const intervals=[],opens=[],writes=[],paints=[];
  const request=deferred(),openGate=deferred(),openStarted=deferred();
  let incoming,now=0,requestCount=0,closeCount=0;
  function element(id) {
    if(!elements.has(id))elements.set(id,{
      value:'',checked:false,hidden:false,disabled:false,textContent:'',innerHTML:'',
      dataset:{},scrollTop:0,clientHeight:0,scrollHeight:0,
      classList:{toggle(){},add(){},remove(){}},handlers:new Map(),
      addEventListener(type,fn){this.handlers.set(type,fn);},
      querySelectorAll(selector){
        // Resolve only generated state controls from the actual markup. This
        // keeps the app's own change handlers and rendered disabled state in use.
        if(id!=='device-fields'||!['[data-value]','[data-unknown]'].includes(selector))return [];
        const key=selector.slice(6,-1),found=[];
        const pattern=new RegExp(`<[^>]+data-${key}="(\\d+)"[^>]*>`,'g');
        for(const match of this.innerHTML.matchAll(pattern)){
          const tag=match[0],child=element(key==='value'?`value-${match[1]}`:`unknown-${match[1]}`);
          child.dataset[key]=match[1];
          child.value=tag.match(/\svalue="([^"]*)"/)?.[1]||'';
          child.checked=/\bchecked\b/.test(tag);child.disabled=/\bdisabled\b/.test(tag);
          found.push(child);
        }
        return found;
      },
    });
    return elements.get(id);
  }
  function fire(id,type='click',extra={}) {
    // Programmatic events still reach listeners on disabled controls. This also
    // checks the opening guards independently of their visible disabled state.
    return element(id).handlers.get(type)?.({target:element(id),...extra});
  }
  const port={
    readable:null,writable:null,
    async open(options) {
      opens.push({port:this,options:{...options}});
      openStarted.resolve();
      if(holdOpen)await openGate.promise;
      this.readable=new ReadableStream({start(controller){incoming=controller;}});
      this.writable=new WritableStream({async write(bytes){
        if(writeGate){writeGate.started.resolve();await writeGate.allow.promise;}
        writes.push(Array.from(bytes));
      }});
    },
    async close(){closeCount++;this.readable=null;this.writable=null;},
    getInfo(){return {usbVendorId:0x1234};},
  };
  function setGlobal(name,value) {
    originals.set(name,Object.getOwnPropertyDescriptor(globalThis,name));
    Object.defineProperty(globalThis,name,{value,writable:true,configurable:true});
  }
  for(const [id,value] of Object.entries({
    'protocol-mode':'auto','serial-mode':'auto',baud:'9600',
    'data-bits':'8',parity:'none','stop-bits':'1',
  }))element(id).value=value;
  element('auto-device').checked=true;
  element('auto-reply').checked=true;
  setGlobal('document',{
    getElementById:element,querySelectorAll:()=>[],querySelector:()=>null,
    addEventListener(){},activeElement:null,
  });

  setGlobal('window',{addEventListener(){}});
  setGlobal('isSecureContext',true);
  // Drive paints independently from the serial streams and scan intervals.
  setGlobal('requestAnimationFrame',callback=>paints.push(callback));
  setGlobal('setInterval',(callback,delay)=>{intervals.push({callback,delay});return intervals.length;});
  if(mockClock)setGlobal('performance',{now:()=>now});
  setGlobal('navigator',{
    serial:{requestPort:()=>{requestCount++;return request.promise;},addEventListener(){},removeEventListener(){}},
    modelContext:{registerTool(tool){tools.set(tool.name,tool);}},
  });
  context.after(async()=>{
    try {
      request.resolve(port);openGate.resolve();
      await Promise.allSettled(connections);
      await fire('disconnect');
    } finally {
      for(const [name,descriptor] of originals) {
        if(descriptor)Object.defineProperty(globalThis,name,descriptor);
        else delete globalThis[name];
      }
    }
  });
  // Only resolve imports and make each module instance unique. Execute the
  // actual app unchanged, without adding exports or replacing its implementation.
  const source=(await readFile(appUrl,'utf8'))
    .replace(/from '(\.\/[^']+)'/g,(_,name)=>`from '${new URL(name,appUrl).href}'`)
    +`\n// isolated test instance ${++instance}\n`;
  await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
  return {
    element,fire,request,openGate,openStarted,port,opens,writes,
    paint(){for(const callback of paints.splice(0))callback();},
    get requestCount(){return requestCount;},
    get closeCount(){return closeCount;},
    connect(){const pending=fire('connect');connections.push(pending);return pending;},
    async push(bytes,fragment=false,waitForTimer=true){
      if(fragment)for(const b of bytes)incoming.enqueue(Uint8Array.of(b));
      else incoming.enqueue(Uint8Array.from(bytes));
      await settle();
      if(waitForTimer)await new Promise(resolve=>setTimeout(resolve,24));
    },
    async advanceTo(time){
      assert.equal(mockClock,true,'advancing time requires a mocked clock');
      assert(time>=now,'the monotonic clock cannot move backwards');
      now=time;
      assert(intervals.length>0,'the app registered its periodic scan callback');
      for(const interval of intervals)interval.callback();
      // tickScan is intentionally launched without awaiting by the real app.
      // Flush its stream cancellation, close and reopen microtasks before asserting.
      await settle();
    },
    async inspect(){
      const tool=tools.get('inspect_taiseia_lab');
      assert(tool,'the public read-only app inspection tool was registered');
      const result=await tool.execute({});
      return JSON.parse(result.content.find(item=>item.type==='text').text);
    },
  };
}

test('imported TaiSEIA device remains selected after switching to S21 and back',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context);
    const profile=structuredClone(PROFILES.find(p=>p.saId===4));
    profile.model='IMPORTED-DH';
    app.element('import-profile').files=[{size:1000,text:async()=>JSON.stringify(profile)}];
    await app.fire('import-profile','change');
    assert.equal((await app.inspect()).device.saId,4);
    app.element('protocol-mode').value='s21';app.fire('protocol-mode','change');
    assert.equal((await app.inspect()).device.saId,'s21');
    app.element('protocol-mode').value='taiseia';app.fire('protocol-mode','change');
    assert.equal((await app.inspect()).device.saId,4);
    assert.equal((await app.inspect()).device.model,'IMPORTED-DH');
  });

test('X50A UART initialization, control readback and passive translator all use the selected device',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context);
    app.element('device-type').value='x50a';app.fire('device-type','change');
    const connecting=app.connect();app.request.resolve(app.port);await connecting;
    assert.equal(app.opens[0].options.baudRate,9600);assert.equal(app.opens[0].options.parity,'even');assert.equal(app.opens[0].options.stopBits,1);
    const init=connectX50A();await app.push(init.slice(0,3));assert.equal(app.writes.length,0);await app.push(init.slice(3));
    assert.equal(hex(app.writes[0]),'06 AA 07 01 06 01 40');assert.equal(app.element('handshake-state').textContent,'已回覆 X50A 初始化');
    await app.push(queryX50A(0xba));assert.equal(app.element('handshake-state').textContent,'握手流程完成（後續命令）');
    await app.push(sampleSetX50A());await app.push(sampleFanX50A());await app.push(queryX50A(0xca));
    const state=await app.inspect();assert.deepEqual([0,1,2,3,4].map(id=>state.device.services.find(s=>s.id===id).raw),[1,2,3,245,7]);
    assert.equal(app.writes.at(-1)[11],0x31);assert.equal(app.element('x50a-settings').hidden,false);assert.equal(app.element('send-status').hidden,true);
    const writes=structuredClone(app.writes),before=await app.inspect();
    app.fire('translation-sample-x50a');assert.equal(Number(app.element('translator-total').textContent),16);
    assert.equal(Number(app.element('translator-invalid').textContent),0);assert.match(app.element('translator-results').innerHTML,/24.5 °C/);
    assert.deepEqual(await app.inspect(),before);assert.deepEqual(app.writes,writes);
  });

test('X50A received under TaiSEIA UART is aligned before replying and queued commands survive',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context),connecting=app.connect();app.request.resolve(app.port);await connecting;
    assert.equal(app.opens[0].options.parity,'none');
    await app.push([...connectX50A(),...queryX50A(0xba)]);await settle();await settle();
    assert.equal(app.opens.at(-1).options.parity,'even');assert.equal(app.opens.at(-1).options.baudRate,9600);
    assert.equal(app.requestCount,1);assert.equal(app.writes.length,2);assert.equal(app.element('device-type').value,'x50a');
    assert.notEqual(app.element('handshake-state').textContent,'握手流程完成（後續命令）','coalesced pre-reply commands cannot confirm a later controller response');
    await app.push(queryX50A(0xca));
    assert.equal(app.element('handshake-state').textContent,'握手流程完成（後續命令）');
  });

test('UART alignment keeps a partial X50A tail until the next read chunk completes it',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context),connecting=app.connect();app.request.resolve(app.port);await connecting;
    const query=queryX50A(0xba);await app.push([...connectX50A(),...query.slice(0,3)]);await settle();await settle();
    assert.equal(app.writes.length,1);await app.push(query.slice(3));assert.equal(app.writes.length,2);
    assert.equal(app.element('handshake-state').textContent,'握手流程完成（後續命令）');
  });

test('automatic scan includes X50A 8E2 compatibility and preserves the working stop-bit variant',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context,{mockClock:true}),connecting=app.connect();app.request.resolve(app.port);await connecting;
    for(const time of [4000,8000,12000,16000])await app.advanceTo(time);
    assert.equal(app.opens.at(-1).options.baudRate,9600);assert.equal(app.opens.at(-1).options.parity,'even');assert.equal(app.opens.at(-1).options.stopBits,2);
    await app.push(connectX50A());await app.push(queryX50A(0xba));
    const opens=app.opens.length;await app.advanceTo(20000);assert.equal(app.opens.length,opens);
    assert.equal(app.element('device-type').value,'x50a');assert.equal(app.element('handshake-state').textContent,'握手流程完成（後續命令）');
  });

test('X50A offline demonstration is marked offline and never opens or writes a physical port',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context);app.element('device-type').value='x50a';app.fire('device-type','change');app.fire('demo');
    const info=await app.inspect();assert.equal(info.discovery.stage,'established');assert.equal(info.discovery.source,'離線');assert.equal(info.device.saId,'x50a');
    assert.equal(info.counts.RX,9);assert.equal(info.counts.TX,9);assert.equal(info.counts.error,0);assert.equal(app.requestCount,0);assert.equal(app.writes.length,0);
    assert.match(app.element('handshake-state').textContent,/離線示範/);assert.match(app.element('state-summary').innerHTML,/24.5 °C/);
  });

for(const [sa,id] of [[1,30],[4,24]])test('buzzer summary updates from actual receive handler and distinguishes disabled, FFFF and reset for SA '+sa,
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context);app.element('device-type').value=String(sa);app.fire('device-type','change');
    assert.match(app.element('state-summary').innerHTML,/id="buzzer-state"[^>]*>開啟/);
    const connecting=app.connect();app.request.resolve(app.port);await connecting;
    await app.push(frame(sa,id|128,1));assert.match(app.element('state-summary').innerHTML,/id="buzzer-state"[^>]*>關閉/);
    await app.push(frame(sa,id|128,0));assert.match(app.element('state-summary').innerHTML,/id="buzzer-state"[^>]*>開啟/);
    app.element('unknown-'+id).checked=true;app.fire('unknown-'+id,'change');assert.match(app.element('state-summary').innerHTML,/未知（FFFF）/);
    app.fire('reset-state');assert.match(app.element('state-summary').innerHTML,/id="buzzer-state"[^>]*>開啟/);
  });

test('all devices without a public buzzer mapping omit its summary',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context);
    for(const device of ['3','8','14','15','s21','cn105','x50a']){
      app.element('device-type').value=device;app.fire('device-type','change');assert.doesNotMatch(app.element('state-summary').innerHTML,/蜂鳴器|buzzer-state/);
    }
  });

test('profile metadata cannot substitute another protocol formatter or inject markup into field labels',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context),profile=structuredClone(PROFILES[0]);
    const power=profile.services.find(s=>s.id===0);power.command='<img src=x onerror=alert(1)>';power.protocol='cn105';power.raw=65535;
    app.element('import-profile').files=[{size:1000,text:async()=>JSON.stringify(profile)}];await app.fire('import-profile','change');
    assert.doesNotMatch(app.element('device-fields').innerHTML,/<img/);assert.equal(app.element('value-0').disabled,true);
    const before=(await app.inspect()).device;profile.protocol='invalid';await app.fire('import-profile','change');
    assert.deepEqual((await app.inspect()).device,before);assert.match(app.element('notice').textContent,/protocol/);
  });

test('clearing capture before a delayed reply retains the reply profile for later translation',
  {timeout:3000,concurrency:false},async context=>{
    // Gate the actual stream write. A wall-clock delay alone can elapse
    // before clear-log runs when tests and builds run concurrently.
    const writeGate={started:deferred(),allow:deferred()};
    const app=await appHarness(context,{writeGate}),profile=structuredClone(PROFILES[0]);profile.replyDelay=20;profile.services.find(s=>s.id===0).name='自訂電源欄位';
    app.element('import-profile').files=[{size:1000,text:async()=>JSON.stringify(profile)}];await app.fire('import-profile','change');
    const connecting=app.connect();app.request.resolve(app.port);await connecting;
    await app.push([6,1,0,255,255,7]);
    await writeGate.started.promise;
    app.fire('clear-log');
    writeGate.allow.resolve();
    await settle();assert.equal(app.writes.length,1);
    app.fire('translator-load-capture');assert.match(app.element('translator-results').innerHTML,/自訂電源欄位/);
  });

test('S21 unspecified target renders blank with its wire sentinel and can be edited back to a temperature',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context);
    app.element('protocol-mode').value='s21';app.fire('protocol-mode','change');
    app.element('test-command').value='02 44 31 31 32 80 41 99 03';
    app.fire('inject');
    assert.equal((await app.inspect()).device.services.find(s=>s.id===3).raw,65535);
    assert.match(app.element('state-summary').innerHTML,/未指定.*80/);
    assert.equal(app.element('value-3').value,'');
    assert.equal(app.element('value-3').disabled,true);
    assert.match(app.element('device-fields').innerHTML,/未指定.*80/);
    app.element('unknown-3').checked=false;app.fire('unknown-3','change');
    assert.equal((await app.inspect()).device.services.find(s=>s.id===3).raw,52);
    assert.equal(Number(app.element('value-3').value),26);
    assert.equal(app.element('value-3').disabled,false);
    app.element('value-3').value='24.5';app.fire('value-3','change');
    app.element('test-command').value='02 46 31 77 03';app.fire('inject');
    const info=await app.inspect();
    const reply=info.records.filter(r=>r.direction==='TX'&&r.bytes[1]===0x47&&r.bytes[2]===0x31).at(-1);
    assert.equal(reply.bytes[5],77,'24.5 C returns fine encoding 28 + 49');
    assert.match(app.element('state-summary').innerHTML,/24\.5 °C/);
  });

test('registration with Class 7 retains registration identity in capture and translation',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context);
    app.element('class-id').value='7';app.fire('class-id','change');
    app.element('test-command').value='06 00 00 FF FF 06';app.fire('inject');
    const info=await app.inspect(),reply=info.records.find(r=>r.direction==='TX');
    assert.equal(reply.bytes[2],7);
    assert.equal(reply.format,'registration');
    assert.match(reply.description,/註冊.*SA 0x01/);
    assert.equal(info.discovery.identitySent!==false,true);
    const report=translateCapture({records:[reply]});
    assert.match(report.packets[0].summary,/註冊回覆/);
    assert.equal(report.packets[0].deviceId,1);
  });

for(const phase of ['requestPort','port.open']) {
  test(`offline controls cannot inject handshake evidence while ${phase} is pending`,
    {timeout:3000,concurrency:false},async context=>{
      const app=await appHarness(context,{holdOpen:phase==='port.open'});
      const connecting=app.connect();
      if(phase==='port.open') {
        app.request.resolve(app.port);
        await app.openStarted.promise;
      }
      for(const id of ['protocol-mode','serial-mode','device-type','auto-device',
        'rescan','demo','inject','test-command','import-profile']) {
        assert.equal(app.element(id).disabled,true,`${id} is disabled while opening`);
      }
      app.element('test-command').value='02 46 31 77 03';
      app.fire('inject');
      app.element('test-command').value='06';
      app.fire('inject');
      app.fire('demo');
      const opening=await app.inspect();
      assert.equal(opening.connected,false);
      assert.equal(opening.device.saId,1);
      assert.equal(opening.counts.RX,0);
      assert.equal(opening.counts.TX,0);
      assert.equal(opening.records.some(record=>record.source==='離線'),false);
      app.request.resolve(app.port);
      app.openGate.resolve();
      await connecting;
      assert.equal((await app.inspect()).connected,true);
      await app.push([0xFF]);
      assert.equal(app.element('detected-protocol').textContent,'尚未偵測');
      assert.equal(app.element('handshake-state').textContent,'等待命令');
      assert.doesNotMatch(app.element('handshake-evidence').textContent,/已完成查詢|離線/);
    });
}

test('the first physical S21 chunk is unknown until decoded and needs a physical ACK',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context);
    const connecting=app.connect();
    app.request.resolve(app.port);
    await connecting;
    await app.push([0x02,0x46,0x31,0x77,0x03]);await settle();
    assert.equal(app.opens.at(-1).options.baudRate,2400);
    assert.equal(app.opens.at(-1).options.parity,'even');
    assert.equal(app.opens.at(-1).options.stopBits,2);
    const state=await app.inspect();
    const raw=state.records.find(record=>record.direction==='RX'&&record.kind==='chunk');
    const parsed=state.records.find(record=>record.direction==='RX'&&record.kind==='frame');
    assert.equal(raw.source,'串口');
    assert.equal(raw.protocol,'unknown');
    assert.deepEqual(raw.bytes,[0x02,0x46,0x31,0x77,0x03]);
    assert.equal(parsed.source,'串口');
    assert.equal(parsed.protocol,'s21');
    assert.equal(state.device.saId,'s21');
    assert.equal(app.element('detected-protocol').textContent,'Daikin S21');
    assert.equal(app.element('handshake-state').textContent,'等待控制器 ACK');
    assert.equal(state.records.some(record=>record.source==='離線'),false);
    await app.push([0x06]);
    assert.equal(app.element('handshake-state').textContent,'握手已確認（ACK）');
    const ack=(await app.inspect()).records.find(record=>
      record.direction==='RX'&&record.kind==='frame'&&record.bytes.length===1);
    assert.equal(ack.source,'串口');
    assert.equal(ack.protocol,'s21');
  });

test('cancelling port selection restores editable controls without leaving handshake evidence',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context);
    const connecting=app.connect();
    const cancelled=new Error('user cancelled');cancelled.name='NotFoundError';
    app.request.reject(cancelled);
    await connecting;
    for(const id of ['connect','protocol-mode','serial-mode','device-type',
      'auto-device','rescan','demo','inject','test-command','import-profile']) {
      assert.equal(app.element(id).disabled,false,`${id} is restored after cancellation`);
    }
    assert.equal((await app.inspect()).connected,false);
    assert.equal(app.element('handshake-state').textContent,'等待命令');
    assert.match(app.element('notice').textContent,/取消/);
  });

test('automatic UART scanning reopens the same port after four seconds and stops on valid S21',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context,{mockClock:true});
    const connecting=app.connect();
    app.request.resolve(app.port);
    await connecting;
    const tai={baudRate:9600,dataBits:8,parity:'none',stopBits:1,flowControl:'none',bufferSize:4096};
    const s21={baudRate:2400,dataBits:8,parity:'even',stopBits:2,flowControl:'none',bufferSize:4096};
    assert.deepEqual(app.opens.map(open=>open.options),[tai]);
    assert.equal(app.requestCount,1);
    assert.match(app.element('scan-status').textContent,/偵測中/);
    await app.push([0x06]);
    await app.advanceTo(3999);
    assert.equal(app.opens.length,1,'a bare ACK neither locks nor advances the scanner early');
    await app.advanceTo(4000);
    assert.deepEqual(app.opens.map(open=>open.options),[tai,s21]);
    assert(app.opens.every(open=>open.port===app.port));
    assert.equal(app.requestCount,1,'automatic reconfiguration reuses the granted port');
    assert.equal(app.closeCount,1);
    assert.equal(Number(app.element('baud').value),2400);
    assert.equal(app.element('parity').value,'even');
    assert.equal(Number(app.element('stop-bits').value),2);
    await app.push([0x02,0x46,0x31,0x77,0x03]);
    assert.equal(app.element('detected-protocol').textContent,'Daikin S21');
    assert.match(app.element('scan-status').textContent,/協議已鎖定/);
    assert.doesNotMatch(app.element('scan-status').textContent,/偵測中/);
    await app.push([0x06]);
    assert.equal(app.element('handshake-state').textContent,'握手已確認（ACK）');
    for(const time of [8000,60000,120000])await app.advanceTo(time);
    assert.equal(app.opens.length,2,'a valid protocol lock prevents all later UART rotation');
    assert.equal(app.closeCount,1);
    assert.equal(app.requestCount,1);
    assert.equal((await app.inspect()).connected,true);
  });

test('automatic UART scanning times out at sixty seconds and never reopens afterwards',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context,{mockClock:true});
    const connecting=app.connect();
    app.request.resolve(app.port);
    await connecting;
    for(let time=4000;time<60000;time+=4000)await app.advanceTo(time);
    assert.equal(app.opens.length,15,'initial open plus fourteen four-second rotations');
    assert.equal(app.closeCount,14);
    assert.equal(app.requestCount,1);
    for(const [index,open] of app.opens.entries()) {
      assert.equal(open.port,app.port);
      assert.deepEqual(
        [open.options.baudRate,open.options.dataBits,open.options.parity,open.options.stopBits],
        [[9600,8,'none',1],[2400,8,'even',2],[2400,8,'even',1],[9600,8,'even',1],[9600,8,'even',2],[4800,8,'even',1]][index%6],
      );
    }
    await app.advanceTo(59999);
    assert.match(app.element('scan-status').textContent,/偵測中/);
    await app.advanceTo(60000);
    assert.match(app.element('notice').textContent,/60 秒內未鎖定協議/);
    assert.doesNotMatch(app.element('scan-status').textContent,/偵測中/);
    assert.equal(app.element('detected-protocol').textContent,'尚未偵測');
    assert.equal(app.element('handshake-state').textContent,'等待命令');
    for(const time of [64000,120000])await app.advanceTo(time);
    assert.equal(app.opens.length,15,'the deadline check must happen before another reopen');
    assert.equal(app.closeCount,14);
    assert.equal(app.requestCount,1);
    assert.equal((await app.inspect()).connected,true,'timeout stops scanning without disconnecting');
  });

test('CN105 automatic scan selects 2400 8E1, responds through UART and confirms only after the next command',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context,{mockClock:true}),connecting=app.connect();app.request.resolve(app.port);await connecting;
    await app.advanceTo(4000);await app.advanceTo(8000);
    assert.equal(app.opens.at(-1).options.stopBits,1);assert.equal(app.opens.at(-1).options.baudRate,2400);assert.equal(app.opens.at(-1).options.parity,'even');
    const c=connectCN105();await app.push(c.slice(0,3));assert.equal(app.writes.length,0);await app.push(c.slice(3));
    assert.equal(hex(app.writes[0]),'FC 7A 01 30 01 00 54');assert.equal(app.element('handshake-state').textContent,'已回覆 CN105 連線');
    assert.equal(app.element('detected-protocol').textContent,'三菱電機 CN105');assert.equal(app.element('device-type').value,'cn105');
    await app.push(queryCN105(2));assert.equal(app.element('handshake-state').textContent,'握手流程完成（後續命令）');
    await app.push(sampleSetCN105());await app.push(queryCN105(2));const state=await app.inspect();assert.equal(state.device.services.find(s=>s.id===3).raw,49);
    assert.equal(app.writes.at(-1)[16],177);assert.equal(app.element('send-status').hidden,true);assert.equal(app.element('cn105-settings').hidden,false);
    await app.advanceTo(12000);assert.equal(app.opens.length,3);
    const before=await app.inspect(),writes=structuredClone(app.writes);
    app.element('translator-input').value='RX: '+hex(sampleSetCN105());app.fire('translator-run');await settle();
    assert.equal(Number(app.element('translator-valid').textContent),1);assert.match(app.element('translator-results').innerHTML,/24.5 °C/);assert.deepEqual(await app.inspect(),before);assert.deepEqual(app.writes,writes);
    app.fire('translation-sample-cn105');assert.equal(Number(app.element('translator-total').textContent),10);assert.deepEqual(app.writes,writes);
    await app.fire('disconnect');assert.equal(app.element('handshake-state').textContent,'等待命令');
  });

test('physical CN105 extra-01 settings query completes response flow and SET is reflected on readback',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context);app.element('protocol-mode').value='cn105';app.fire('protocol-mode','change');
    const connecting=app.connect();app.request.resolve(app.port);await connecting;await app.push(connectCN105());
    const bad=queryCN105(0x20);await app.push(bad);assert.equal((await app.inspect()).discovery.confirmedAt,null);assert.equal(app.writes.length,1);
    const q=[252,66,1,48,16,2,1,...Array(14).fill(0),122];await app.push(q);
    assert.equal(app.writes.at(-1)[1],0x62);assert.equal(app.element('handshake-state').textContent,'握手流程完成（後續命令）');
    await app.push([252,66,1,48,16,3,1,...Array(14).fill(0),121]);assert.equal(app.writes.at(-1)[5],3);assert.equal(app.writes.at(-1)[11],182);
    await app.push(sampleSetCN105());assert.equal(app.writes.at(-1)[1],0x61);await app.push(q);
    const d=app.writes.at(-1).slice(5,-1);assert.deepEqual([d[3],d[4],d[6],d[7],d[10],d[11]],[1,3,5,7,12,177]);
    const state=await app.inspect();assert.equal(state.device.services.find(s=>s.id===0).raw,1);assert.equal(state.device.services.find(s=>s.id===3).raw,49);
    await app.push([252,65,1,48,16,1,255,0,1,3,8,3,1,0,0,0,0,0,0,0,0,110]);assert.equal(app.writes.at(-1)[1],0x61);
    await app.push(q);assert.deepEqual([app.writes.at(-1)[8],app.writes.at(-1)[10],app.writes.at(-1)[11],app.writes.at(-1)[12],app.writes.at(-1)[16]],[1,8,3,1,174]);
  });

test('physical S21 D2 startup ACK permits F1 polling but cannot confirm a handshake alone',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context);app.element('protocol-mode').value='s21';app.fire('protocol-mode','change');
    const connecting=app.connect();app.request.resolve(app.port);await connecting;
    await app.push([2,68,50,48,166,3]);assert.deepEqual(app.writes,[[6]]);assert.equal((await app.inspect()).discovery.confirmedAt,null);
    assert.equal(app.element('handshake-state').textContent,'已回覆，待確認');
    await app.push([2,70,49,119,3]);assert.equal(app.writes[1][0],6);assert.equal(app.writes[1][2],71);
    await app.push([6]);assert.equal(app.element('handshake-state').textContent,'握手已確認（ACK）');
    app.element('translator-input').value='RX: 02 44 32 30 A6 03';app.fire('translator-run');assert.match(app.element('translator-results').innerHTML,/ACK-only/);
  });

test('physical S21 D4 compatibility is ACK-only and subsequent controls update UI and F1 readback',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context);app.element('protocol-mode').value='s21';app.fire('protocol-mode','change');
    const connecting=app.connect();app.request.resolve(app.port);await connecting;
    await app.push([2,68,50,48,166,3]);await app.push([2,68,52,48,93,5,3]);
    assert.deepEqual(app.writes,[[6],[6]]);assert.equal((await app.inspect()).discovery.confirmedAt,null);
    assert.equal((await app.inspect()).device.services.find(s=>s.id===0).raw,0);
    // Fixed wire vector: on, heat, 24 C, fan 3. Then query actual state.
    await app.push([2,68,49,49,52,76,53,91,3]);assert.deepEqual(app.writes.at(-1),[6]);
    const state=await app.inspect();for(const [id,raw] of [[0,1],[1,4],[3,48],[2,53]])assert.equal(state.device.services.find(s=>s.id===id).raw,raw);
    assert.match(app.element('device-fields').innerHTML,/value-3/);
    await app.push([2,70,49,119,3]);assert.deepEqual(app.writes.at(-1),[6,2,71,49,49,52,76,53,94,3]);
    await app.push([6]);assert.equal(app.element('handshake-state').textContent,'握手已確認（ACK）');
    await app.push([2,68,52,48,93,5,3]);assert.deepEqual(app.writes.at(-1),[6]);
    assert.deepEqual((await app.inspect()).device,state.device);
  });

test('a CN105 frame decoded at the S21 UART preset is queued until TX framing is corrected',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context,{mockClock:true}),connecting=app.connect();app.request.resolve(app.port);await connecting;await app.advanceTo(4000);
    assert.equal(app.opens.at(-1).options.stopBits,2);
    await app.push([...connectCN105(),...queryCN105(2)]);await settle();
    assert.equal(app.opens.at(-1).options.stopBits,1);assert.equal(app.opens.length,3);assert.equal(app.requestCount,1);
    assert.equal(app.writes.length,2);assert.equal(app.writes[0][1],0x7a);assert.equal(app.writes[1][1],0x62);
    assert.notEqual(app.element('handshake-state').textContent,'握手流程完成（後續命令）','a coalesced query arrived before our reply and cannot confirm receipt');
    await app.push(queryCN105(2));
    assert.equal(app.element('handshake-state').textContent,'握手流程完成（後續命令）');
  });

test('CN105 selection, import, offline demonstration and TaiSEIA restoration remain independent',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context);app.element('device-type').value='4';app.fire('device-type','change');
    const p=structuredClone(CN105_PROFILE);p.services.find(s=>s.id===24).raw=65535;
    await app.fire('import-profile','change',{target:{files:[{size:1000,text:async()=>JSON.stringify(p)}],value:''}});
    assert.equal(app.element('device-type').value,'cn105');assert.equal(Number(app.element('stop-bits').value),1);assert.equal(Number(app.element('baud').value),2400);
    assert.match(app.element('device-fields').innerHTML,/value="65535"/);app.fire('demo');const state=await app.inspect();
    assert.equal(state.discovery.stage,'established');assert.equal(state.discovery.source,'離線');assert.equal(app.writes.length,0);assert.match(app.element('handshake-state').textContent,/離線示範/);
    app.element('protocol-mode').value='taiseia';app.fire('protocol-mode','change');assert.equal(app.element('device-type').value,4);
  });

test('translating a D1 command while physically connected cannot write UART or change device and handshake',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context);
    app.element('protocol-mode').value='s21';
    app.fire('protocol-mode','change');
    const connecting=app.connect();
    app.request.resolve(app.port);
    await connecting;
    await app.push([0x02,0x46,0x31,0x77,0x03]);
    await app.push([0x06]);
    const before=await app.inspect();
    assert.equal(before.connected,true);
    assert.equal(before.device.saId,'s21');
    assert.equal(before.device.services.find(service=>service.id===0).raw,0);
    assert.equal(before.device.services.find(service=>service.id===3).raw,52);
    assert.equal(app.element('handshake-state').textContent,'握手已確認（ACK）');
    const handshakeText=app.element('handshake-state').textContent;
    const handshakeEvidence=app.element('handshake-evidence').textContent;
    const writesBefore=structuredClone(app.writes);
    assert.equal(writesBefore.length,1,'the mock UART observed the real F1 reply');
    assert.equal(writesBefore[0][0],0x06);
    assert.equal(writesBefore[0][1],0x02);

    // This valid setting would turn the current device on and lower its 26 C
    // target to 25 C if it accidentally reached the simulation engine.
    app.element('translator-input').value='RX: 02 44 31 31 33 4E 41 68 03';
    app.fire('translator-input','input');
    app.fire('translator-run');
    await settle();
    assert.equal(Number(app.element('translator-total').textContent),1);
    assert.equal(Number(app.element('translator-valid').textContent),1);
    assert.match(app.element('translator-results').innerHTML,/S21 D1.*開機.*25 °C/);
    assert.match(app.element('translator-notice').textContent,/已轉譯 1 筆/);

    const after=await app.inspect();
    assert.equal(after.connected,true);
    assert.deepEqual(after.device,before.device,'translation cannot execute the D1 setting');
    assert.deepEqual(app.writes,writesBefore,'translation cannot transmit a serial command or ACK');
    assert.deepEqual(after.discovery,before.discovery,'translation cannot alter handshake evidence');
    assert.equal(app.element('handshake-state').textContent,handshakeText);
    assert.equal(app.element('handshake-evidence').textContent,handshakeEvidence);
    assert.deepEqual(after.counts,before.counts,'translation is not simulator RX/TX traffic');
    assert.deepEqual(after.records,before.records);
  });

import {initFujitsu,readFujitsu,writeFujitsu,FUJITSU_PROFILE,FUJITSU_GROUPS,FujitsuEngine} from '../dist/fujitsu.js';

test('Fujitsu Web Serial replies keep flowing with a full log, paused paints and fragmented polling',
  {timeout:7000,concurrency:false},async context=>{
    const app=await appHarness(context),el=app.element,log=el('packet-log');
    let replacements=0,formWrites=0,summary=el('state-summary').innerHTML;
    const rows=[];
    function append(html){
      for(const [,id] of html.matchAll(/data-record="(\d+)"/g)){
        const row={dataset:{record:id},remove(){rows.splice(rows.indexOf(this),1);},
          classList:{add(){},remove(){}},closest:()=>row,querySelector:()=>null};
        rows.push(row);
      }
    }
    Object.defineProperties(log,{
      innerHTML:{set(html){replacements++;rows.length=0;append(html);}},
      firstElementChild:{get:()=>rows[0]},lastElementChild:{get:()=>rows.at(-1)}
    });
    log.querySelector=()=>null;
    log.insertAdjacentHTML=(where,html)=>{assert.equal(where,'beforeend');append(html);};
    el('device-type').value='fujitsu';app.fire('device-type','change');
    const connecting=app.connect();app.request.resolve(app.port);await connecting;
    Object.defineProperty(el('state-summary'),'innerHTML',{
      get:()=>summary,set(html){formWrites++;summary=html;}
    });
    const engine=new FujitsuEngine(),expected=[];
    const send=async (frames,fragment=false)=>{
      for(const f of frames)expected.push(Array.from(engine.handle(f).responses[0]));
      await app.push(frames.flatMap(f=>Array.from(f)),fragment);
      assert.equal(app.writes.length,expected.length,'TX completion cannot depend on a paint');
    };
    await send([initFujitsu()],true);
    await send([initFujitsu(2)],true);
    await send(['init1','init2','init3'].map(name=>readFujitsu(FUJITSU_GROUPS[name])));
    const cycle=['A','B','C'].map(name=>readFujitsu(FUJITSU_GROUPS[name]));
    app.paint();
    for(let i=0;i<26;i++){
      await send(Array(4).fill(cycle).flat());
      app.paint();
    }
    assert.equal(rows.length,600);
    assert.equal(replacements,1,'one initial render, then incremental appends and evictions');
    const retained=rows.at(-1);
    app.fire('pause');
    await send(cycle,true);app.paint();
    assert.equal(rows.at(-1),retained);
    assert.equal(formWrites,0,'reading registers never redraws the form');
    app.fire('pause');
    assert.equal(rows.length,600);
    assert.equal(rows.at(-7),retained,'resume reuses the original rows');
    assert.equal(replacements,1);
    app.fire('packet-log','click',{target:retained});
    assert.ok(el('selected-id').textContent.startsWith('#'+retained.dataset.record+' '));
    await send([writeFujitsu([[0x1000,1],[0x1002,245]])]);
    await send(cycle);
    app.paint();
    assert.equal(formWrites,1);
    assert.match(summary,/開機.*24.5 °C/);
    assert.deepEqual(app.writes,expected);
    const report=await app.inspect();
    assert.equal(report.discovery.stage,'established');
    assert.deepEqual(report.counts,{RX:expected.length,TX:expected.length,error:0});
    assert.equal(app.opens.length,1);
    app.fire('clear-log');
    assert.equal(rows.length,0);
    await send(cycle);
    app.paint();
    assert.equal(rows.length,6);
  });

test('Fujitsu workbench detects 8N1 automatically, replies, reads back and translates without injecting serial commands',
  {timeout:4000,concurrency:false},async context=>{
    const app=await appHarness(context);
    const connecting=app.connect();app.request.resolve(app.port);await connecting;
    const first=initFujitsu();
    await app.push(first.slice(0,3));assert.equal(app.writes.length,0);
    await app.push(first.slice(3));assert.equal(hex(app.writes[0]),'00 00 00 00 01 01 FF FD');
    assert.equal(app.element('device-type').value,'fujitsu');
    assert.equal(app.element('fujitsu-settings').hidden,false);
    assert.equal(app.element('send-status').hidden,true);
    assert.equal((await app.inspect()).discovery.stage,'identity-sent');
    await app.push(initFujitsu(2));assert.equal(hex(app.writes[1]),'01 00 00 00 01 01 FF FC');
    assert.equal((await app.inspect()).discovery.stage,'established');
    assert.equal(app.opens.length,1,'shares the 9600/8N1 serial slot');
    await app.push(writeFujitsu([[0x1000,1],[0x1002,245],[0x1003,11]]));
    await app.push(readFujitsu([0x1000,0x1002,0x1003]));
    assert.equal(hex(app.writes.at(-1).slice(5,-2)),'01 10 00 00 01 10 02 00 F5 10 03 00 0B');
    assert.match(app.element('state-summary').innerHTML,/開機.*24.5 °C/);
    const before=await app.inspect();app.fire('translation-sample-fujitsu');
    assert.equal(Number(app.element('translator-total').textContent),20);
    assert.equal(Number(app.element('translator-invalid').textContent),0);
    assert.equal(app.writes.length,4);assert.deepEqual(await app.inspect(),before);
  });

test('Fujitsu offline workbench, temperature offset, sensor FFFF, feature import and switching families',
  {timeout:3000,concurrency:false},async context=>{
    const app=await appHarness(context),el=app.element;
    el('protocol-mode').value='fujitsu';app.fire('protocol-mode','change');
    assert.equal(el('baud').value,9600);assert.equal(el('parity').value,'none');
    assert.equal(Number(el('value-4147').value),27);
    el('value-4147').value='21.25';app.fire('value-4147','change');
    el('value-8224').value='-3.75';app.fire('value-8224','change');
    const raw=async id=>(await app.inspect()).device.services.find(s=>s.id===id).raw;
    assert.equal(await raw(0x1033),7150);assert.equal(await raw(0x2020),4650);
    el('unknown-4147').checked=true;app.fire('unknown-4147','change');
    assert.equal(await raw(0x1033),65535);
    app.fire('demo');
    const demo=await app.inspect();
    assert.equal(demo.counts.RX,10);assert.equal(demo.counts.TX,10);
    assert.equal(demo.counts.error,0);assert.equal(demo.discovery.stage,'established');
    assert.equal(app.writes.length,0);assert.equal(await raw(0x1002),245);
    app.fire('reset-state');assert.equal(await raw(0x1002),260);
    const profile=structuredClone(FUJITSU_PROFILE);
    profile.services.find(s=>s.id===0x1023).enabled=false;
    el('import-profile').files=[{size:8000,text:async()=>JSON.stringify(profile)}];
    await app.fire('import-profile','change');
    assert.doesNotMatch(el('device-fields').innerHTML,/左右擺風/);
    assert.doesNotMatch(el('quick-commands').innerHTML,/左右擺風/);
    el('protocol-mode').value='taiseia';app.fire('protocol-mode','change');
    assert.equal(el('fujitsu-settings').hidden,true);assert.equal((await app.inspect()).device.saId,1);
  });

import {greeDemo,GREE_PROFILE} from '../dist/gree.js';
import {mideaDemo,MIDEA_PROFILE} from '../dist/midea.js';
for(const [protocol,baud,parity,demo,profile] of [
  ['gree',4800,'even',greeDemo,GREE_PROFILE],['midea',9600,'none',mideaDemo,MIDEA_PROFILE]
]){
  test(protocol+' serial candidate, two real writes, lock and passive translation',
    {timeout:5000,concurrency:false},async context=>{
      const app=await appHarness(context,{mockClock:true}),el=app.element;
      const connecting=app.connect();app.request.resolve(app.port);await connecting;
      if(protocol==='gree')for(let time=4000;time<=20000;time+=4000)await app.advanceTo(time);
      assert.equal(app.opens.at(-1).options.baudRate,baud);
      const frames=demo(),idx=protocol==='gree'?0:2,first=frames[idx];
      await app.push(first.slice(0,3));assert.equal(app.writes.length,0);
      await app.push(first.slice(3));
      assert.equal(el('device-type').value,protocol);
      assert.equal(app.writes.length,1);
      assert.match(el('protocol-evidence').textContent,/候選/);
      const count=app.opens.length;
      await app.advanceTo(protocol==='gree'?24000:4000);
      assert.equal(app.opens.length,count);
      await app.push(frames[idx+1]);
      assert.equal((await app.inspect()).discovery.stage,'established');
      assert.match(el('scan-status').textContent,/協議已鎖定/);
      await app.advanceTo(45000);
      assert.equal(app.opens.length,count);
      await app.push(frames[idx+2]);
      assert.match(el('state-summary').innerHTML,/開機.*24/);
      const before=await app.inspect();app.fire('translation-sample-'+protocol);
      assert.equal(Number(el('translator-total').textContent),2*frames.length);
      assert.equal(Number(el('translator-invalid').textContent),0);
      assert.equal(app.writes.length,3);assert.deepEqual(await app.inspect(),before);
    });
  test(protocol+' offline demo, profile settings, serial presets and import',
    {timeout:4000,concurrency:false},async context=>{
      const app=await appHarness(context),el=app.element;
      el('device-type').value=protocol;app.fire('device-type','change');
      assert.equal(el('baud').value,baud);assert.equal(el('parity').value,parity);
      assert.equal(el(protocol+'-settings').hidden,false);
      assert.equal(el('fujitsu-settings').hidden,true);
      assert.equal(el('test-command').value,hex(demo()[0]));
      if(protocol==='gree'){
        el('gree-variant').value='cs532ax31';el('gree-codec').value='half16';
      }else{
        assert.doesNotMatch(el('device-fields').innerHTML,/累計能耗/);
        el('midea-sync').value='portasplit';el('midea-capabilities').checked=false;
        el('midea-energy').value='bcd';
      }
      el(protocol+'-delay').value='30';app.fire(protocol+'-apply');
      const changed=(await app.inspect()).device;
      assert.equal(changed.replyDelay,30);
      if(protocol==='gree'){
        assert.equal(changed.variant,'cs532ax31');assert.equal(changed.tempCodec,'half16');
        el('value-4').value='23.5';app.fire('value-4','change');
      }else{
        assert.equal(changed.syncMode,'portasplit');assert.equal(changed.capabilities,false);
        assert.match(el('device-fields').innerHTML,/累計能耗/);
        el('value-11').value='123456.78';app.fire('value-11','change');
      }
      app.fire('demo');
      const result=await app.inspect();
      assert.equal(result.discovery.stage,'established');
      assert.equal(result.counts.RX,demo(changed).length);assert.equal(result.counts.TX,result.counts.RX);
      assert.equal(result.counts.error,0);assert.equal(app.writes.length,0);
      const value=id=>result.device.services.find(s=>s.id===id).raw;
      assert.equal(value(0),1);assert.equal(value(3),protocol==='gree'?24:49);
      assert.equal(protocol==='gree'?value(4):value(11),protocol==='gree'?47:12345678);
      app.fire('reset-state');
      assert.equal((await app.inspect()).device.services.find(s=>s.id===0).raw,0);
      el('protocol-mode').value='taiseia';app.fire('protocol-mode','change');
      assert.equal(el(protocol+'-settings').hidden,true);
      el('import-profile').files=[{size:7000,text:async()=>JSON.stringify(profile)}];
      await app.fire('import-profile','change');
      assert.equal(el('device-type').value,protocol);
      assert.equal((await app.inspect()).device.replyDelay,0);
    });
}

test('misaligned Gree candidate aligns TX, expires and resumes scanning without a permanent lock',
  {timeout:4000,concurrency:false},async context=>{
    const app=await appHarness(context,{mockClock:true});
    const connecting=app.connect();app.request.resolve(app.port);await connecting;
    await app.push(greeDemo()[0]);await settle();await settle();
    assert.equal(app.writes.length,1);assert.equal(app.opens.at(-1).options.baudRate,4800);
    assert.equal((await app.inspect()).discovery.candidate,true);
    await app.advanceTo(10001);
    assert.equal((await app.inspect()).discovery.candidate,false);
    await app.advanceTo(14002);
    const q=mideaDemo();
    await app.push(q[2]);await settle();await settle();
    await app.push(q[3]);await settle();
    assert.equal((await app.inspect()).discovery.stage,'established');
    assert.equal(app.opens.at(-1).options.baudRate,9600);
    assert.equal(app.opens.at(-1).options.parity,'none');
  });

const s21F1=[0x02,0x46,0x31,0x77,0x03];
const registerTai=frame(0,0,65535);
async function openAuto(context,select){
  const app=await appHarness(context,{mockClock:true});
  if(select!==undefined){
    app.element('device-type').value=String(select);app.fire('device-type','change');
  }
  const connecting=app.connect();app.request.resolve(app.port);await connecting;
  return app;
}


// Byte fixtures from the D17 probe replay (synthetic, not from customer devices).
// The prior multi-protocol probes and wake idle are the part an offline demo skips.
test('selecting Fujitsu pins 9600 8N1 through D17 probing, wake and all nine exchanges',async context=>{
  const app=await openAuto(context,'fujitsu');
  assert.equal(app.element('protocol-mode').value,'fujitsu');
  assert.equal(app.element('serial-mode').value,'auto');
  assert.equal(app.element('fujitsu-port-hint').hidden,false);
  assert.equal(Number(app.element('fujitsu-delay').value),0);
  assert.deepEqual(app.opens[0].options,{baudRate:9600,dataBits:8,parity:'none',stopBits:1,flowControl:'none',bufferSize:4096});
  await app.push(registerTai,true);
  assert.equal(app.writes.length,0,'must not answer the preceding common registration');
  for(let t=4000;t<=24000;t+=4000)await app.advanceTo(t);
  assert.equal(app.opens.length,1,'never rotate the UART while waiting');
  // Model the wrong-polarity INIT1 received by a standard USB UART.
  // The receiver may include trailing bytes with an invalid stop bit.
  for(const [i,hex] of ['fffffff7ffffffff01','fffffff7ffffffff0102','fffffff7ffffffff01'].entries()){
    await app.advanceTo(24600+400*i);
    await app.push(Buffer.from(hex,'hex'),true);
    assert.equal(app.writes.length,0);
  }
  const exchanges=[
    ['000000000400000000fffb','000000000101fffd'],
    ['010000000400040001fff5','010000000101fffc'],
    ['030000000400010101fff5','0300000009010001000001010000ffef'],
    ['030000001c0110011101120113011401150117011a011d01200130013101420143fe0f','03000000390101100001011100010112000101130001011400010115000101170001011a0001011d00010120000101300006013100010142000601430001fdd9'],
    ['03000000140150015101520153015401550156017001710193fc25','03000000290101500001015100010152000101530001015400000155000001560000017000010171000101930001fc08'],
    ['030000001a10001001100210031010101110a01022102310a9103110331034fcc5','03000000350110000000100100011002010410030000101000011011000010a00001102200031023000010a900031031018110331e2d10340000fbce'],
    ['03000000261100110111021103110411051106110711081109112011211144120012011202120312041141fd91','030000004d011100000011010000110200001103ffff1104ffff1105ffff1106ffff1107ffff110800001109ffff1120000011210000114400001200ffff1201ffff1202ffff1203ffff1204ffff1141ffffe581'],
    ['03000000181400140114021403140414051406140e200020202021f001fd8f','0300000031011400ffff1401ffff1402ffff1403ffff1404ffff1405ffff1406ffff140effff2000ffff20201fbd20210000f001ffffe8ad'],
    ['030000001a10001001100210031010101110a01022102310a9103110331034fcc5','03000000350110000000100100011002010410030000101000011011000010a00001102200031023000010a900031031018110331e2d10340000fbce']
  ];
  for(const [n,[tx,rx]] of exchanges.entries()){
    await app.advanceTo(26100+n*400);
    await app.push(Buffer.from(tx,'hex'),true);
    assert.equal(app.writes.length,n+1);
    assert.equal(Buffer.from(app.writes[n]).toString('hex'),rx);
    assert.equal((await app.inspect()).discovery.stage,n?'established':'identity-sent');
  }
  const state=await app.inspect();
  assert.equal(state.device.saId,'fujitsu');
  assert.equal(state.discovery.protocol,'fujitsu');
  assert.equal(app.opens.length,1);
});

test('Fujitsu device pin preserves manual UART and previous discovery preferences',async context=>{
  const app=await appHarness(context);
  const choose=(id,value)=>{app.element(id).value=value;app.fire(id,'change');};
  choose('device-type','fujitsu');
  choose('device-type','s21');
  assert.equal(app.element('protocol-mode').value,'auto');
  assert.equal(app.element('fujitsu-port-hint').hidden,true);
  assert.equal(app.element('baud').value,2400);
  choose('protocol-mode','cn105');
  choose('device-type','fujitsu');
  choose('device-type','4');
  assert.equal(app.element('protocol-mode').value,'taiseia');
  assert.equal((await app.inspect()).device.saId,4);
  choose('serial-mode','manual');
  app.element('baud').value='19200';app.element('parity').value='even';
  choose('device-type','fujitsu');
  assert.equal(app.element('protocol-mode').value,'fujitsu');
  assert.equal(app.element('serial-mode').value,'manual');
  assert.equal(app.element('baud').value,'19200');
  assert.equal(app.element('parity').value,'even');
});

test('user can explicitly return to automatic protocol discovery after choosing Fujitsu',async context=>{
  const app=await appHarness(context);
  app.element('device-type').value='fujitsu';app.fire('device-type','change');
  app.element('protocol-mode').value='auto';app.fire('protocol-mode','change');
  const opening=app.connect();app.request.resolve(app.port);await opening;
  await app.push(registerTai,true);
  assert.equal(app.element('protocol-mode').value,'auto');
  assert.equal((await app.inspect()).discovery.protocol,'taiseia');
  assert.equal(app.writes.length,1);
});

test('S21 frame crossing a scan boundary completes at 2400 8E2 without a reopen',async context=>{
  const app=await openAuto(context);
  await app.advanceTo(4000);await app.advanceTo(7995);
  await app.push(s21F1.slice(0,2));await app.advanceTo(8000);
  assert.equal(app.opens.length,2);
  await app.push(s21F1.slice(2));await app.push([6]);
  assert.equal((await app.inspect()).discovery.stage,'confirmed');
  assert.equal(app.opens.length,2);assert.equal(app.writes.length,1);
});

test('continued partial headers at a scan boundary cannot hold the UART indefinitely',async context=>{
  const app=await openAuto(context);
  await app.advanceTo(3995);await app.push([6]);await app.advanceTo(4000);
  assert.equal(app.opens.length,1);
  for(const t of [4100,4200,4300]){await app.push([6]);await app.advanceTo(t);}
  assert.equal(app.opens.length,2);
  assert.equal(app.writes.length,0);
});

test('an echoed S21 ACK plus G1 must not be accepted as a controller acknowledgement',async context=>{
  const app=await openAuto(context,'s21');
  await app.advanceTo(100);await app.push(s21F1);
  assert.equal(app.writes.length,1);await app.push(app.writes[0]);
  assert.equal((await app.inspect()).discovery.confirmedAt,null);
  assert.equal(app.writes.length,1);
  const echo=await app.inspect();
  assert.equal(echo.counts.error,0);assert.ok(echo.records.some(r=>r.echo===true));
  await app.push([6]);assert.equal((await app.inspect()).discovery.stage,'confirmed');
});

test('TaiSEIA detected during an S21 slot corrects TX and requires a successful addressed reply',async context=>{
  const app=await openAuto(context);
  await app.advanceTo(4000);await app.push(registerTai);await settle();
  assert.equal(app.opens.at(-1).options.baudRate,9600);
  assert.equal(app.opens.at(-1).options.parity,'none');assert.equal(app.opens.at(-1).options.stopBits,1);
  assert.equal(app.writes.length,1);
  await app.push(frame(1,126,65535));
  assert.equal((await app.inspect()).discovery.confirmedAt,null,'unsupported service is not a handshake');
  app.element('auto-reply').checked=false;app.fire('auto-reply','change');
  await app.push(frame(1,0,65535));
  assert.equal((await app.inspect()).discovery.confirmedAt,null,'no reply, no handshake');
  app.element('auto-reply').checked=true;app.fire('auto-reply','change');
  await app.push(frame(1,0,65535));
  assert.equal((await app.inspect()).discovery.stage,'established');
});

test('a manually refused TaiSEIA SA cannot hold the scanner or force an unwanted UART change',async context=>{
  const app=await appHarness(context,{mockClock:true});
  app.element('auto-device').checked=false;app.fire('auto-device','change');
  const pending=app.connect();app.request.resolve(app.port);await pending;
  await app.push(frame(4,0,65535));
  assert.equal((await app.inspect()).discovery.protocol,null);
  await app.advanceTo(4000);await app.push(frame(4,0,65535));
  assert.equal(app.writes.length,0);assert.equal(app.opens.length,2);
  await app.push(s21F1);await app.push([6]);
  assert.equal((await app.inspect()).discovery.stage,'confirmed');
});

test('an expired Gree candidate restores selected device and wraps the original slot order',async context=>{
  const app=await openAuto(context,4);
  for(let t=4000;t<=20000;t+=4000)await app.advanceTo(t);
  await app.push(greeDemo()[0]);assert.equal((await app.inspect()).device.saId,'gree');
  await app.advanceTo(30001);
  const state=await app.inspect();
  assert.equal(state.device.saId,4);assert.equal(state.discovery.deviceId,4);
  assert.equal(app.opens.at(-1).options.baudRate,9600);assert.equal(app.opens.at(-1).options.parity,'none');
  assert.equal(app.element('gree-settings').hidden,true);
  await app.push(registerTai);await app.push(frame(4,0,65535));
  assert.equal((await app.inspect()).discovery.stage,'established');
});

test('a provisional profile is discarded on rescan or disconnect, a confirmed one is retained',async context=>{
  const app=await openAuto(context,'cn105');
  const [, ,q1,q2]=mideaDemo();
  await app.push(q1);await settle();assert.equal((await app.inspect()).device.saId,'midea');
  await app.fire('rescan');assert.equal((await app.inspect()).device.saId,'cn105');
  assert.equal(app.opens.at(-1).options.baudRate,2400);
  await app.push(q1);await settle();await app.fire('disconnect');
  assert.equal((await app.inspect()).device.saId,'cn105');
  await app.connect();await app.push(q1);await settle();await app.push(q2);
  assert.equal((await app.inspect()).discovery.stage,'established');
  await app.fire('disconnect');assert.equal((await app.inspect()).device.saId,'midea');
});

test('manual UART parameters survive a valid S21 request under automatic protocol selection',async context=>{
  const app=await appHarness(context,{mockClock:true});
  app.element('serial-mode').value='manual';app.fire('serial-mode','change');
  app.element('baud').value='19200';
  const pending=app.connect();app.request.resolve(app.port);await pending;
  await app.push(s21F1);await app.push([6]);
  assert.equal(app.writes.length,1);assert.equal(app.opens.length,1);
  assert.equal(app.opens[0].options.baudRate,19200);
  assert.equal((await app.inspect()).discovery.stage,'confirmed');
});

test('candidate timeout cancels stale Midea responses even if the same family returns',async context=>{
  const app=await appHarness(context,{mockClock:true});
  app.element('device-type').value='midea';app.fire('device-type','change');
  app.element('serial-mode').value='manual';app.fire('serial-mode','change');
  const pending=app.connect();app.request.resolve(app.port);await pending;
  app.element('midea-delay').value='1000';app.fire('midea-apply');
  await app.push(mideaDemo()[2]);await app.push(mideaDemo()[3]);
  await app.advanceTo(10001);
  assert.equal(app.opens.length,1);
  app.element('midea-delay').value='0';app.fire('midea-apply');
  await app.push(mideaDemo()[2]);
  assert.equal((await app.inspect()).discovery.stage,'responding');
  assert.equal(app.writes.length,1);
});

test('a single read with a new brand after a confirmed Midea pair cannot move the UART',async context=>{
  const app=await openAuto(context);
  const [, ,first,second]=mideaDemo();
  await app.push(first);await app.push(second);
  assert.equal((await app.inspect()).discovery.stage,'established');
  await app.push([...first,...s21F1,...connectCN105()]);await settle();
  assert.equal(app.opens.length,1);assert.equal((await app.inspect()).discovery.protocol,'midea');
  assert.equal(app.writes.length,3);assert.ok(app.writes.every(r=>r[10]===0xc0));
});

test('fixed TaiSEIA target selection is preserved when a non-Tai profile was displayed first',async context=>{
  const app=await appHarness(context,{mockClock:true});
  for(const id of ['4','midea']){
    app.element('device-type').value=id;app.fire('device-type','change');
  }
  app.element('auto-device').checked=false;app.fire('auto-device','change');
  const pending=app.connect();app.request.resolve(app.port);await pending;
  await app.push(frame(1,0,65535));assert.equal(app.writes.length,0);
  await app.push(registerTai);await app.push(frame(4,0,65535));
  assert.equal(app.writes.length,2);assert.equal((await app.inspect()).device.saId,4);
  assert.equal((await app.inspect()).discovery.stage,'established');
});

test('queued Midea B5 and status replies remain ordered after the second successful exchange',async context=>{
  const app=await openAuto(context,'midea');
  const [b1,b2,q1,q2]=mideaDemo();
  await app.push([...b1,...q1,...q2,...b2]);await settle();
  assert.deepEqual(app.writes.map(r=>r[10]),[0xb5,0xc0,0xc0,0xb5]);
  assert.equal((await app.inspect()).discovery.stage,'established');
});

for(const [protocol,start,follow] of [
  ['taiseia',registerTai,frame(4,0,65535)],
  ['fujitsu',initFujitsu(1),initFujitsu(2)]
]){
  test('a pending Midea response yields to '+protocol+' on the shared 8N1 port without leaking a reply',async context=>{
    const app=await openAuto(context,4);
    // The controller changes family after B5, before a delayed C0 is due.
    await app.push(mideaDemo()[0]);assert.equal(app.writes[0][10],0xb5);
    assert.equal((await app.inspect()).discovery.candidate,true);
    app.element('midea-delay').value='1500';app.fire('midea-apply');
    await app.push(mideaDemo()[2]);await app.push(start);await settle();
    assert.equal(app.writes.length,2);assert.notEqual(app.writes[1][0],0xaa);
    await app.push(follow);
    const state=await app.inspect();
    assert.equal(state.discovery.stage,'established');assert.equal(state.discovery.protocol,protocol);
    assert.equal(state.device.saId,protocol==='taiseia'?4:'fujitsu');
    assert.equal(app.opens.length,1);assert.equal(app.writes.length,3);
  });
}

test('a Gree candidate superseded by S21 keeps the aligned UART after acknowledgement',async context=>{
  const app=await openAuto(context,'gree');
  await app.push(greeDemo()[0]);assert.equal((await app.inspect()).discovery.candidate,true);
  await app.push(s21F1);await settle();await app.push([6]);
  await app.advanceTo(11000);
  assert.equal((await app.inspect()).discovery.stage,'confirmed');
  assert.equal(app.opens.length,2);assert.equal(app.opens.at(-1).options.baudRate,2400);
  assert.equal(app.opens.at(-1).options.stopBits,2);
  assert.equal(app.writes.length,2);
  await app.fire('disconnect');assert.equal((await app.inspect()).device.saId,'s21');
});

test('USB byte fragments cannot turn a truncated Gree write into a false candidate',async context=>{
  const app=await openAuto(context,4);
  const gree=greeDemo()[2];
  assert.equal(gree.at(-1),registerTai[0]);
  await app.push([...gree.slice(0,-1),...registerTai],true);
  await app.push(frame(4,0,65535),true);
  const result=await app.inspect();
  assert.equal(result.discovery.protocol,'taiseia');
  assert.equal(result.device.saId,4);
  assert.equal(result.discovery.stage,'established');
  assert.equal(app.writes.length,2);
  assert.equal(app.opens.length,1);
});

test('USB discovery recovers a complete target inside an unfinished CN105 query',async context=>{
  const app=await openAuto(context,4);
  await app.push([...queryCN105(2).slice(0,5),...registerTai],true);
  await app.advanceTo(100);
  await app.push(frame(4,0,65535));
  const result=await app.inspect();
  assert.equal(result.discovery.stage,'established');
  assert.equal(result.device.saId,4);
  assert.equal(app.writes.length,2);
});

test('a different family crossing the tentative expiry boundary is preserved',async context=>{
  const app=await openAuto(context,4);
  await app.push(mideaDemo()[2]);
  await app.advanceTo(9995);
  await app.push(registerTai.slice(0,3));
  await app.advanceTo(10000);
  await app.push(registerTai.slice(3));
  await app.push(frame(4,0,65535));
  const state=await app.inspect();
  assert.equal(state.discovery.protocol,'taiseia');
  assert.equal(state.discovery.stage,'established');
});

for(const profile of PROFILES){
  test('serial registration and addressing for TaiSEIA SA '+profile.saId,async context=>{
    const app=await openAuto(context,profile.saId);
    await app.push([6,...registerTai],true);
    assert.equal(app.writes[0][7],profile.saId);
    assert.equal((await app.inspect()).discovery.stage,'identity-sent');
    await app.push(frame(profile.saId,0,65535));
    const state=await app.inspect();
    assert.equal(state.discovery.protocol,'taiseia');
    assert.equal(state.device.saId,profile.saId);
    assert.equal(state.discovery.stage,'established');
    assert.equal(app.writes.length,2);
  });
}

test('CH340 24000 only: serial UI, COM5 samples, ESPHome writes, combined readback, disconnect',async context=>{
 const app=await appHarness(context);
 app.element('protocol-mode').dispatchEvent=ev=>app.fire('protocol-mode',ev.type);
 const {sample24,encode24}=await import('../dist/ch34024.js');
 const {makeTable}=await import('../dist/ch340.js');
 const table=makeTable(new FujitsuEngine());
 const raw=['fefefefefefefefefe0e30', 'fefefefefefefefefefece0ece00', 'f0fefefe3efecefef0cecef0ce3ecefe0ecefefececececece3ecece0ececefec0cecec0ce0e3e003000', 'f0fefefe3efefefefefefecefefe3efefe0efefecefefefe0e3efefe0efececef0fe0ef0ce003e00', 'f0fefefe3efecefefecefececefe3ecefefefecefefe3efefece3efefefefece3e3e3efe3e00fe30'];
 const expected=new FujitsuEngine();
 const html=await readFile(new URL('../dist/index.html',import.meta.url),'utf8');
 assert(!html.includes('48000')&&!html.includes('id="direct-connect"'));
 assert.match(html,/id="rw-connect"/);
 app.element('serial-mode').value='manual';
 app.element('baud').value='19200';
 app.element('parity').value='even';
 const pending=app.fire('rw-connect');app.request.resolve(app.port);await pending;
 assert.equal(app.opens.length,1);assert.equal(app.opens[0].options.baudRate,24000);
 assert.equal(app.element('protocol-mode').value,'fujitsu');
 async function send(bytes,data=sample24(bytes)){
   const n=app.writes.length;
   await app.push(data,true,false);
   assert.equal(app.writes.length,n+1,hex(bytes));
   assert.deepEqual(app.writes[n],[...encode24(expected.handle(bytes).responses[0])]);
 }
 for(const [i,row] of table.entries()){
   await send(Uint8Array.from(row.request),Buffer.from(raw[i],'hex'));
   if(i===2){
     await send(writeFujitsu([[0x1000,1]]),Buffer.from('fefefefefefefefefefece0e0e','hex'));
     await send(readFujitsu([0x1000]),Buffer.from('f0fefefe3efefefe0ece00','hex'));
     assert.match(app.element('handshake-evidence').textContent,/寫入 1 筆，收到回讀 1 筆/);
     assert.equal(Number(app.element('value-4096').value),1);
   }
 }
 assert.match(app.element('handshake-state').textContent,/可測試控制/);
 await send(writeFujitsu([[0x1000,0]]));
 await send(writeFujitsu([[0x1002,245]]));
 await send(readFujitsu([0x1000,0x1002]));
 assert.match(app.element('handshake-evidence').textContent,/寫入 3 筆，收到回讀 2 筆/);
 await app.push([0,1,2,3]);await new Promise(resolve=>setTimeout(resolve,25));
 assert.equal(app.writes.length,10);assert.equal(app.opens.length,1);
 await app.fire('disconnect');assert.equal(app.element('rw-connect').hidden,false);
 assert.equal(app.element('baud').value,'19200');assert.equal(app.element('parity').value,'even');
});

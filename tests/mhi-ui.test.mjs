import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {bindMhiUI} from '../dist/mhi-ui.js';
import {MHI_DEFAULT,MhiLink,encodeMhiState} from '../dist/mhi.js';

const asset=path=>readFile(new URL(path,import.meta.url),'utf8');
const html=await asset('../dist/index.html');
const vectors=JSON.parse(await asset('./mhi-vectors.json'));
const wire=hex=>hex.match(/../g).join(' ');
const example={
  bytes:33,tx:wire(vectors.status.find(s=>s.id==='cool-33').hex),
  rx:wire(vectors.replies.find(s=>s.id==='idle-33-1').hex),
  firmware:'1.0',total:12,valid:3,handshake:true,
};

function fakeDom(){
  const elements=new Map();
  function make(){
    const children=[],classes=new Set(),listeners=new Map();
    return {
      children,hidden:false,value:'',checked:false,disabled:false,textContent:'',
      dataset:{},listeners,invalid:false,
      checkValidity(){return !this.invalid;},
      classList:{
        toggle(k,v){if(v)classes.add(k);else classes.delete(k);},
        contains(k){return classes.has(k);},
      },
      addEventListener(event,fn){listeners.set(event,fn);},
      get childElementCount(){return children.length;},
      get lastElementChild(){return {remove:()=>children.pop()};},
      prepend(node){children.unshift(node);},
      append(...nodes){children.push(...nodes);},
      replaceChildren(...nodes){children.splice(0,children.length,...nodes);},
    };
  }
  function element(id){
    assert.ok(html.includes('id="'+id+'"'),'missing UI element '+id);
    if(!elements.has(id))elements.set(id,make());
    return elements.get(id);
  }
  const $=id=>element('mhi-'+id);
  const fire=(id,kind='click')=>$(id).listeners.get(kind)({target:$(id)});
  const edit=(id,value)=>{
    if(typeof value==='boolean')$(id).checked=value;
    else $(id).value=String(value);
    return fire(id,'change');
  };
  return {document:{getElementById:element,createElement:make},$,fire,edit};
}

function harness({supported=true,uartBusy=()=>false}={}){
  const ui=fakeDom(),locks=[],changes=[];
  let session;
  class FakeLink{
    constructor({onUpdate,onLog}){
      session=this;
      this.onUpdate=onUpdate;
      this.onLog=onLog;
      this.snapshot={phase:'idle',state:{...MHI_DEFAULT},total:0,valid:0};
    }
    publish(patch){this.snapshot={...this.snapshot,...patch};this.onUpdate(this.snapshot);}
    async connect(){this.publish({phase:'connecting'});this.publish({phase:'ready',firmware:'1.0'});}
    async disconnect(){this.publish({phase:'idle',firmware:''});}
    async start(){this.publish({phase:'running'});}
    async stop(){this.publish({phase:'ready'});}
    async set(patch){
      changes.push(patch);
      this.publish({state:{...this.snapshot.state,...patch}});
    }
    demo(){this.publish({...example,phase:'demo'});}
  }
  const panel=bindMhiUI({document:ui.document,Link:FakeLink,uartBusy,supported,lockTabs:b=>locks.push(b)});
  return {...ui,locks,session,panel,changes};
}

test('MHI is a dedicated bridge panel. UART discovery never includes MHI',()=>{
  assert.match(html,/data-tab="mhi">三菱重工 SPI/);
  assert.match(html,/id="mhi" class="tab-panel" hidden/);
  assert.doesNotMatch(html.match(/id="protocol-mode"[^]*?<\/select>/)[0],/mhi/i);
  assert.match(html,/GPIO4[^]*?SCK[^]*?GPIO18[^]*?GPIO5[^]*?MOSI[^]*?GPIO19[^]*?GPIO6[^]*?MISO[^]*?GPIO20/);
  for(const key of ['mode','fan','length']){
    const choices=html.match(new RegExp('id="mhi-'+key+'"[^]*?</select>'))[0];
    const values=[...choices.matchAll(/option value="([^"]+)"/g)].map(m=>m[1]);
    assert.deepEqual(values,{mode:['0','2','4','1','3'],fan:['7','0','1','2','6'],length:['auto','20','33']}[key]);
  }
});

test('validated USB firmware alone never reports the controller handshake',async()=>{
  const {panel,$,fire,session,locks}=harness();
  await fire('start');
  assert.equal(panel.active,false);
  await fire('connect');
  assert.ok(panel.active);
  assert.equal($('connection').textContent,'C3 已驗證');
  assert.equal($('badge').textContent,'等待啟動');
  await fire('start');
  assert.equal($('badge').textContent,'等待 C6 回覆');
  session.publish(example);
  assert.equal($('badge').textContent,'C6 握手成功');
  assert.equal($('valid').textContent,'3');
  assert.equal($('total').textContent,'12');
  assert.equal($('tx').textContent,example.tx);
  assert.equal($('rx').textContent,example.rx);
  session.publish({handshake:false,valid:0});
  assert.equal($('badge').textContent,'等待 C6 回覆');
  await fire('stop');
  assert.equal($('badge').textContent,'等待啟動');
  assert.equal($('total').textContent,'0');
  assert.ok(panel.active);
  await fire('disconnect');
  assert.equal(panel.active,false);
  assert.deepEqual(locks,[true,false]);
  assert.equal($('rx').textContent,'等待控制器回覆');
});

test('all controls send typed patches. Short-only format clears horizontal swing',async()=>{
  const {$,fire,edit,changes,session}=harness();
  for(const field of ['mode','fan'])for(const value of field==='mode'?[2,4,1,3,0]:[0,1,2,6,7]){
    await edit(field,value);
    assert.deepEqual(changes.at(-1),{[field]:value});
  }
  await edit('target',16.5);await edit('room',26.25);await edit('power',false);
  await edit('vertical',true);await edit('horizontal',true);
  assert.equal($('power-state').textContent,'關機');
  assert.equal($('degrees').textContent,'16.5');
  assert.match($('readback').textContent,/26\.25/);
  await edit('length','20');
  assert.deepEqual(changes.at(-1),{length:'20',horizontal:false});
  assert.equal($('horizontal').disabled,true);
  await edit('horizontal',true);
  assert.equal($('horizontal').checked,false);
  await edit('length','33');
  assert.equal($('horizontal').disabled,false);
  await fire('reset');
  assert.deepEqual(session.snapshot.state,MHI_DEFAULT);
});

test('incoming C6 updates do not interrupt a temperature edit. Invalid edits roll back',async()=>{
  const {$,edit,fire,session,changes}=harness();
  await fire('connect');await fire('start');
  $('target').value='17.';
  await fire('target','input');
  session.publish({...example,state:{...MHI_DEFAULT,target:27.5,mode:4}});
  assert.equal($('target').value,'17.');
  assert.equal($('mode').value,'4');
  assert.equal($('degrees').textContent,'27.5');
  $('target').invalid=true;
  await edit('target','100');
  assert.equal(changes.length,0);
  assert.equal($('target').value,'27.5');
  assert.match($('notice').textContent,/16 至 30/);
  session.publish({phase:'idle',error:'C3 已離線'});
  assert.equal($('connection').textContent,'尚未連接 C3');
  assert.equal($('notice').textContent,'C3 已離線');
});

test('offline sample remains available without Web Serial and is never counted as a live handshake',async()=>{
  const {$,fire,panel,session}=harness({supported:false});
  assert.equal($('connect').disabled,true);
  assert.match($('notice').textContent,/Chrome/);
  await fire('connect');
  assert.equal(session.snapshot.phase,'idle');
  await fire('demo');
  assert.equal(panel.active,false);
  assert.equal($('badge').textContent,'離線資料');
  assert.equal($('tx').textContent,example.tx);
  assert.equal($('start').hidden,true);
  await fire('disconnect');
  assert.equal($('demo').hidden,false);
});

test('cannot steal UART, double-open during chooser, or retain lock on cancellation',async()=>{
  let busy=true,release,count=0;
  const {$,panel,fire,session}=harness({uartBusy:()=>busy});
  await fire('connect');
  assert.equal(panel.active,false);
  busy=false;panel.refresh();
  session.connect=()=>new Promise((resolve,reject)=>{
    count++;
    release=()=>reject(Object.assign(Error('cancel'),{name:'NotFoundError'}));
  });
  const pending=fire('connect');
  assert.ok(panel.active);
  await fire('connect');await fire('demo');
  assert.equal(count,1);
  assert.equal(session.snapshot.phase,'idle');
  release();await pending;
  assert.equal(panel.active,false);
  assert.equal($('connect').disabled,false);
  assert.match($('notice').textContent,/取消/);
});

test('log stays bounded and text-only. Page hide closes the bridge',async()=>{
  const {$,panel,fire,session}=harness();
  await fire('connect');
  for(let i=0;i<103;i++)session.onLog({kind:'command',message:'<b>'+i+'</b>'});
  assert.equal($('log').childElementCount,100);
  assert.equal($('log').children[0].children[1].textContent,'<b>102</b>');
  await fire('clear');assert.equal($('log').childElementCount,0);
  assert.equal($('empty').hidden,false);
  await panel.close();
  assert.equal(panel.active,false);
});

test('production MhiLink processes bridge identity, controller vectors, UI edits and STOP in order',async t=>{
  const {document,$,fire,edit}=fakeDom();
  let incoming;
  const written=[];
  class SimulatedBridgeLink extends MhiLink{
    constructor(options){
      super({...options,transportFactory:({onData})=>{
        incoming=line=>onData(new TextEncoder().encode(line+'\n'));
        return {
          connected:false,
          async connect(config){
            assert.equal(config.baudRate,115200);
            this.connected=true;
            return true;
          },
          async send(data){
            const command=new TextDecoder().decode(data).trim(),word=command.split(' ')[1];
            written.push(command);
            incoming(word==='HELLO'?'MHI1 ID C3 1.0.0':'MHI1 OK '+word);
            return true;
          },
          async disconnect(){this.connected=false;},
        };
      }});
    }
  }
  const panel=bindMhiUI({document,supported:true,Link:SimulatedBridgeLink});
  t.after(()=>panel.close());
  await fire('connect');
  assert.deepEqual(written,['MHI1 HELLO']);
  assert.match($('firmware').textContent,/v1\.0\.0/);
  await fire('start');
  assert.equal(written[1],'MHI1 GO '+encodeMhiState(MHI_DEFAULT));
  const tx=vectors.status.find(v=>v.id==='cool-33'),rx=vectors.replies.find(v=>v.id==='swing-on-33-1');
  const state={...tx,length:'auto'};
  const idle=vectors.replies.find(v=>v.id==='idle-33-1').hex;
  incoming('MHI1 F 1 '+encodeMhiState(state)+' '+tx.hex+' '+tx.hex);
  assert.equal($('valid').textContent,'0','MOSI echo is not a controller response');
  for(const seq of [2,3])incoming('MHI1 F '+seq+' '+encodeMhiState(state)+' '+tx.hex+' '+idle);
  assert.equal($('badge').textContent,'等待 C6 回覆');
  incoming('MHI1 F 4 '+encodeMhiState({...state,...rx.changes})+' '+tx.hex+' '+rx.hex);
  assert.equal($('badge').textContent,'C6 握手成功');
  assert.equal($('vertical').checked,true);
  assert.equal($('horizontal').checked,true);
  assert.equal($('log').children[0].dataset.kind,'command');
  await edit('length','20');
  assert.match(written[2],/^MHI1 SET C0/);
  assert.equal($('horizontal').disabled,true);
  assert.equal($('badge').textContent,'等待 C6 回覆');
  await fire('disconnect');
  assert.equal(written.at(-1),'MHI1 STOP');
  assert.equal(panel.active,false);
});

test('production demo locally rebuilds frames and never opens a USB device',async()=>{
  const {document,$,fire,edit}=fakeDom();
  const panel=bindMhiUI({document,supported:false});
  await fire('demo');
  assert.equal($('badge').textContent,'離線資料');
  assert.equal($('tx').textContent.split(' ').length,33);
  await edit('length','20');await edit('target',24.5);
  assert.equal($('tx').textContent.split(' ').length,20);
  assert.equal($('degrees').textContent,'24.5');
  assert.equal($('valid').textContent,'0');
  await fire('disconnect');
  assert.equal(panel.active,false);
});

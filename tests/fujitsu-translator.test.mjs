import assert from 'node:assert/strict';
import test from 'node:test';
import {hex} from '../dist/protocol.js';
import {connectCN105} from '../dist/cn105.js';
import {connectX50A} from '../dist/x50a.js';
import {decodePacket,translateText,translateCapture,translationText} from '../dist/translator.js';
import {fujitsuTranslationSample} from '../dist/translator-samples.js';
import {initTranslator} from '../dist/translator-ui.js';

// Fixed vectors, independent of the simulator's frame builder.
const init='00 00 00 00 04 00 00 00 00 FF FB';
const ack='00 00 00 00 01 01 FF FD';
const init2='01 00 00 00 04 00 04 00 01 FF F5';
const setFan='02 00 00 00 04 10 03 00 08 FF DE';
const readFan='03 00 00 00 02 10 03 FF E7';
const writeAck='02 00 00 00 01 01 FF FB';
const replyFan='03 00 00 00 05 01 10 03 00 08 FF DB';
const restart='FC 00 00 00 01 02 FF 00';
const bytes=s=>s.split(' ').map(n=>parseInt(n,16));
const wire=sample=>sample.text.split('\n').map(s=>s.slice(4));

test('Fujitsu translator preserves the big-endian 16-bit checksum and warns about reversed directions',()=>{
  for(const [direction,frames] of [['RX',[init,init2,setFan,readFan]],['TX',[ack,writeAck,replyFan,restart,'FE 00 00 00 01 02 FE FE']]]){
    for(const s of frames){
      const b=Object.freeze(bytes(s)),p=decodePacket(b,{direction});
      assert.equal(p.protocol,'fujitsu');assert.equal(p.deviceId,'fujitsu');assert.equal(p.hex,s);
      const sum=(b.at(-2)<<8)|b.at(-1);
      assert.equal(p.checksum.expected,sum);assert.equal(p.checksum.actual,sum);
      assert.ok(p.checksum.valid);assert.equal(p.fields.at(-1).raw,s.slice(-5));assert.equal(p.fields.at(-1).length,2);
      assert.match(decodePacket(b,{direction:direction==='RX'?'TX':'RX'}).warnings.join(' '),/方向/);
    }
  }
  const bad=decodePacket(bytes(setFan.replace('FF DE','FE DE')));
  assert.equal(bad.status,'error');assert.equal(bad.checksum.expected,0xffde);assert.equal(bad.checksum.actual,0xfede);
  assert.match(translationText({packets:[bad]}),/FE DE/);
});

test('Fujitsu translator separates 02 writes from S21, FC restart from CN105 and 03 reads from S21 ETX across line breaks',()=>{
  const rows=['02 46 31 77 03','06',setFan,writeAck,readFan,replyFan,restart,hex(connectCN105()),hex(connectX50A()),'06 01 03 FF FF 04',init,ack];
  const protocols=['s21','s21','fujitsu','fujitsu','fujitsu','fujitsu','fujitsu','cn105','x50a','taiseia','fujitsu','fujitsu'];
  const all=rows.join(' ').split(' ');
  for(let n=1;n<all.length;n++){
    const text=all.slice(0,n).join(' ')+'\n'+all.slice(n).join(' ');
    const {packets}=translateText(text);
    assert.deepEqual(packets.map(p=>p.protocol),protocols);
    assert.deepEqual(packets.map(p=>p.hex),rows);
  }
});

test('Fujitsu translator keeps damaged batches intact and resumes at a valid packet after truncation or noise',()=>{
  for(const s of wire(fujitsuTranslationSample())){
    const b=bytes(s);b[b.length-1]^=1;
    const {packets}=translateText(hex(b)+' '+init);
    assert.deepEqual(packets.map(p=>p.hex),[hex(b),init]);assert.equal(packets[0].status,'error');
  }
  const partial='02 00 00 00 10 10 00';
  assert.deepEqual(translateText(partial+' '+init).packets.map(p=>p.hex),[partial,init]);
  // A valid frame immediately after a truncated frame must survive even
  // when their boundary coincidentally forms an S21 ETX or a valid XOR.
  for(const s of wire(fujitsuTranslationSample())){
    const b=bytes(s);
    for(let i=1;i<b.length;i++)for(const next of [init2,readFan]){
      assert.equal(translateText(hex(b.slice(0,i))+' '+next).packets.at(-1).hex,next);
    }
  }
  for(const s of [init,setFan,readFan,'03 00 00 00 04 00 01 01 01 FF F5']){
    for(let b=0;b<256;b++)assert.ok(translateText(hex([b])+' '+s).packets.some(p=>p.hex===s));
  }
});

test('Fujitsu sample includes both handshakes, all six groups, a write and its readback, and survives JSON reimport',()=>{
  const sample=fujitsuTranslationSample(),auto=translateText(sample.text);
  assert.equal(sample.count,20);assert.equal(auto.packets.length,20);
  assert.deepEqual(auto.packets.map(p=>p.direction),Array.from({length:20},(_,i)=>i%2?'TX':'RX'));
  for(const p of auto.packets)assert.ok(p.protocol==='fujitsu'&&p.checksum.valid);
  for(const i of [12,15])assert.match(auto.packets[i].summary,/24\.5 °C/);
  const capture={profiles:{1:{protocol:'fujitsu'}},records:auto.packets.map(p=>({
    kind:'frame',id:p.index,protocol:'fujitsu',direction:p.direction,profileRevision:1,bytes:p.bytes
  }))};
  const imp=translateCapture(capture);
  assert.deepEqual(imp.warnings,[]);
  assert.deepEqual(imp.packets.map(p=>p.hex),wire(sample));
  assert.deepEqual(imp.packets.map(p=>p.fields),auto.packets.map(p=>p.fields));
});

test('Fujitsu translator UI loads a synthetic example without touching capture or live controls',t=>{
  const elements=new Map();
  const get=id=>{
    if(!elements.has(id))elements.set(id,{classList:{toggle(){}},value:'',checked:false,addEventListener(type,cb){this[type]=cb;}});
    return elements.get(id);
  };
  const previous=Object.getOwnPropertyDescriptor(globalThis,'document');
  Object.defineProperty(globalThis,'document',{configurable:true,value:{getElementById:get}});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'document',previous);else delete globalThis.document;});
  const tr=initTranslator({getCapture(){assert.fail('should not load capture');},openTab(){}});
  get('translation-sample-fujitsu').click();
  assert.equal(get('translator-protocol').value,'fujitsu');
  assert.equal(get('translator-total').textContent,20);assert.equal(get('translator-valid').textContent,20);
  assert.match(get('translator-results').innerHTML,/富士通 TFSXW1/);
  assert.match(get('translator-results').innerHTML,/24\.5 °C/);
  tr.loadBytes(bytes(setFan),{protocol:'fujitsu',direction:'RX'});
  assert.equal(get('translator-protocol').value,'fujitsu');assert.equal(get('translator-total').textContent,1);
});

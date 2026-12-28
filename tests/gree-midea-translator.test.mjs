import test from 'node:test';
import assert from 'node:assert/strict';
import {decodePacket,translateCapture,translateText} from '../dist/translator.js';
import {airTranslationSample} from '../dist/translator-samples.js';
import {hex,frame} from '../dist/protocol.js';
import {initFujitsu} from '../dist/fujitsu.js';
import {greeDemo,GreeEngine,GREE_PROFILE} from '../dist/gree.js';
import {mideaDemo,checksumMidea} from '../dist/midea.js';

const g=greeDemo()[0],m=mideaDemo()[2];
for(const [family,count,request,other] of [['gree',10,g,m],['midea',12,m,g]]){
  test(family+' two-way sample, no mode hint, direction checks and stream recovery',()=>{
    const sample=airTranslationSample(family);
    assert.equal(sample.count,count);
    const {packets}=translateText(sample.text);
    assert.equal(packets.length,count);
    for(const [i,p] of packets.entries()){
      assert.equal(p.protocol,family);
      assert.equal(p.direction,i%2?'TX':'RX');
      assert.equal(p.checksum.valid,true);
      assert.equal(p.status,'valid',p.warnings.join(' '));
      assert.ok(p.fields.length>=3);
    }
    assert.ok(decodePacket(request,{direction:'TX'}).warnings.some(s=>s.includes('方向')));
    const corrupted=request.slice();corrupted[corrupted.length-1]^=0xff;
    const mixed=translateText(hex([...corrupted,...other,...request])).packets;
    assert.equal(mixed.length,3);
    assert.equal(mixed[0].status,'error');assert.equal(mixed[0].hex,hex(corrupted));
    assert.equal(mixed[1].hex,hex(other));assert.equal(mixed[2].hex,hex(request));
    const short=translateText(hex([...request.slice(0,11),...other])).packets;
    assert.equal(short.length,2);assert.equal(short[0].status,'error');
    assert.equal(short[1].hex,hex(other));
  });
}
test('mixed brand stream preserves packet boundaries across shared and distinct UART settings',()=>{
  const b=hex([0xff,...g,...m,...frame(0,8,65535),...initFujitsu(1),...m,...g]);
  const packets=translateText(b).packets;
  assert.deepEqual(packets.map(p=>p.protocol),['unknown','gree','midea','taiseia','fujitsu','midea','gree']);
  assert.ok(packets.slice(1).every(p=>p.checksum.valid));
});
test('Midea rejects a bad inner CRC even with a corrected outer checksum',()=>{
  const bad=m.slice();bad[bad.length-2]^=1;
  bad[bad.length-1]=checksumMidea(bad.slice(1,-1));
  const result=translateText(hex([...bad,...m])).packets;
  assert.equal(result.length,2);
  assert.equal(result[0].status,'error');assert.equal(result[1].status,'valid');
  assert.match(result[0].warnings.join(' '),/CRC/);
  assert.equal(result[0].checksum.actual,result[0].checksum.expected);
});
test('JSON replay uses saved Gree half-degree profile and reports invalid snapshots',()=>{
  const profile=structuredClone(GREE_PROFILE);profile.tempCodec='half16';profile.services[4].raw=47;
  const bytes=Array.from(new GreeEngine(profile).handle(g).responses[0]);
  const data={profiles:{1:profile},records:[{kind:'frame',protocol:'gree',profileRevision:1,direction:'TX',bytes}]};
  const result=translateCapture(data);
  assert.deepEqual(result.warnings,[]);
  assert.equal(result.packets[0].fields.find(f=>f.label==='回風溫度').value,'23.5 °C');
  profile.tempCodec='unsupported';assert.equal(translateCapture(data).warnings.length,1);
});

test('a partial Gree or Midea frame cannot consume the next complete six-byte TaiSEIA query',()=>{
  const follow=frame(0,8,65535);
  for(const q of [g,m])for(let i=1;i<q.length;i++){
    const last=translateText(hex([...q.slice(0,i),...follow])).packets.at(-1);
    assert.equal(last.protocol,'taiseia');assert.equal(last.hex,hex(follow));
  }
});

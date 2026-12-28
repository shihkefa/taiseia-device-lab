export function newProbe(info={}){
  return {adapter:info?.usbVendorId===0x1a86&&info.usbProductId===0x7523?'CH340':'USB UART',raw:0,tail:[],counts:[0,0,0,0],poll:0};
}
const frames=['000000000400000000fffb','000000000101fffd','010000000400040001fff5','010000000101fffc'];
export function count(p,r){
  if(r.source!=='串口'||!r.bytes?.length)return;
  if(r.kind==='chunk'&&r.direction==='RX'){
    p.raw+=r.bytes.length;p.tail=p.tail.concat(Array.from(r.bytes).slice(-22)).slice(-22);return;
  }
  if(r.protocol!=='fujitsu'||r.kind==='error')return;
  const i=frames.indexOf(Array.from(r.bytes,x=>x.toString(16).padStart(2,'0')).join(''));
  if(i>=0 && r.direction===(i%2?'TX':'RX'))p.counts[i]++;
  if(r.bytes[0]===3&&r.direction==='RX'&&(r.checksumValid||r.reconstructed))p.poll++;
}
export function describe(p){
  const [a,b,c,d]=p.counts;
  const state=!p.raw?'尚無資料，請確認串口與接線。':!a?(p.poll?'已收到讀取命令，可能於握手後才開始監看。':'尚未辨識 Init1。請確認模式、串口與共地。'):!b?'尚未送出 ACK1，請確認自動回覆。':!c?'已送出 ACK1，尚未看到 Init2。檢查回傳方向與延遲。':!d?'尚未送出 ACK2。':!p.poll?'已送出 ACK2，等待後續讀取。':'已觀察到兩段收發及讀取命令。';
  return [p.adapter+'  ·  累計接收 '+p.raw+' bytes','Init1 × '+a+'   →   ACK1 × '+b,'Init2 × '+c+'   →   ACK2 × '+d,'讀取命令 × '+p.poll,state,'最近 RX  '+(p.tail.map(x=>x.toString(16).padStart(2,'0')).join(' ').toUpperCase()||'—')].join('\n');
}

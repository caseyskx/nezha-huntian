// 混天绫背景：由数百条等距细线织成，静态绘制一次，不做动画
export const BG={silk:['混天绫',[4,24,31],[92,10,12],[222,50,28],[255,160,112]],sea:['东海',[4,20,30],[6,52,74],[22,126,150],[160,226,220]],lotus:['莲花',[22,14,26],[96,24,52],[212,84,116],[255,204,196]],night:['素夜',[8,14,18],[17,27,33],[34,49,57],[72,92,100]]};
export function paintSilk(c,name){const W=c.width=Math.min(1920,innerWidth*1.25),H=c.height=W*innerHeight/innerWidth,x=c.getContext('2d'),[,g,a,b,h]=BG[name]||BG.silk,rgb=(p,o=1)=>`rgba(${p.map(Math.round)},${o})`,mix=(p,q,t)=>p.map((v,i)=>v+(q[i]-v)*t);
 const bgG=x.createLinearGradient(0,0,W*.4,H);bgG.addColorStop(0,rgb(mix(g,[20,70,84],.42)));bgG.addColorStop(1,rgb(mix(g,[0,0,0],.45)));x.fillStyle=bgG;x.fillRect(0,0,W,H);
 const M=Math.max(H,W*.62),rib=(y0,amp,wd,ph,tw,op)=>{const n=300;for(let i=0;i<n;i++){const s=i/(n-1)*2-1,gr=x.createLinearGradient(-20,0,W+20,0);
  for(let k=0;k<=22;k++){const t=k/22,f=.5+.5*Math.sin(t*tw*2.1+s*2.7+ph),e=.5+.5*Math.sin(s*11+t*7+ph);let col=f<.55?mix(a,b,f/.55):mix(b,h,(f-.55)/.45*.62);col=mix(col,a,e*.3);gr.addColorStop(t,rgb(col,op))}
  x.strokeStyle=gr;x.lineWidth=Math.max(1.4,wd*M/n*2.3);x.beginPath();
  for(let k=0;k<=70;k++){const t=k/70,cy=y0*H+Math.sin(t*4.4+ph)*amp*M+(.5-t)*M*.34,wv=wd*M*(.42+.58*Math.abs(Math.cos(t*tw+ph*.6))),y=cy+s*wv+Math.sin(s*4+t*8+ph)*M*.012;if(k)x.lineTo(-20+t*(W+40),y);else x.moveTo(-20,y)}x.stroke()}};
 rib(.2,.1,.09,3.6,3.2,.34);rib(.55,.17,.17,.7,3.7,.95);
 const v=x.createLinearGradient(0,0,W*.62,0);v.addColorStop(0,rgb(g,.8));v.addColorStop(1,rgb(g,0));x.fillStyle=v;x.fillRect(0,0,W,H);if(innerWidth<760){x.fillStyle=rgb(g,.42);x.fillRect(0,0,W,H)}}

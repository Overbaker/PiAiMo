// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Deterministic geometry for the explicitly simulated Rhino in the tutorial.
export function courtyardSvg(revised = false, reference = false) {
  const p = (x,y,z=0) => [500+(x-y)*9, 180+(x+y)*4.6-z*7.5];
  const pts = a => a.map(v=>p(...v).join(',')).join(' ');
  const polygon = (a,fill,stroke='#8c9694') => `<polygon points="${pts(a)}" fill="${fill}" stroke="${stroke}" stroke-width="1.2"/>`;
  let out = `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="640" viewBox="0 0 1000 640"><rect width="1000" height="640" fill="#eef0ee"/>`;
  out += polygon([[-10,-10],[50,-10],[50,44],[-10,44]],'#e1e5e0','#cdd4ce');
  for(let i=-10;i<=50;i+=5)out+=`<path d="M${p(i,-10)}L${p(i,44)}M${p(-10,i)}L${p(50,i)}" stroke="#d3dad4" stroke-width=".7"/>`;
  out += polygon([[9,9],[31,9],[31,23],[9,23]],'#b8c7aa');
  out += polygon([[15,12],[25,12],[25,20],[15,20]],'#b2c9cc','#9bb6ba');
  const boxes = [[0,0,40,8,16],[0,8,8,32,16],[32,8,40,32,16],[8,24,32,32,revised?8:16]];
  for(const [x,y,X,Y,H] of boxes){
    out+=polygon([[x,y,H],[X,y,H],[X,Y,H],[x,Y,H]],'#fafaf4');
    out+=polygon([[X,y,0],[X,Y,0],[X,Y,H],[X,y,H]],'#b9c3c4');
    out+=polygon([[x,Y,0],[X,Y,0],[X,Y,H],[x,Y,H]],'#d5dcda');
    for(let z=1;z<H;z+=4){
      out+=polygon([[x+.4,Y,z],[X-.4,Y,z],[X-.4,Y,z+2.2],[x+.4,Y,z+2.2]],'#768c93','#8e9ea2');
      out+=polygon([[X,y+.4,z],[X,Y-.4,z],[X,Y-.4,z+2.2],[X,y+.4,z+2.2]],'#637a83','#8e9ea2');
    }
    if(revised||reference)for(let xx=x+1;xx<X;xx+=1.6) out+=polygon([[xx,Y+.35,0],[xx+.25,Y+.35,0],[xx+.25,Y+.35,H],[xx,Y+.35,H]],'#f1e6cc','#b6ac96');
  }
  out+=`<text x="48" y="570" font-family="sans-serif" font-size="19" fill="#566763">${reference?'FACADE / VERTICAL FINS':revised?'COURTYARD / ITERATION 02':'COURTYARD / MASSING 01'}</text><text x="48" y="599" font-family="sans-serif" font-size="12" letter-spacing="2" fill="#7c8a83">AiMo · DEMONSTRATION GEOMETRY</text></svg>`;
  return out;
}

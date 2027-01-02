// 실제 창에서만: 주소의 물음표 뒤로 어느 화면인지 받고, 숨은 설치 엔진의 진행을 전한다.
const q=new URLSearchParams(location.search),app=document.getElementById('app'),host=window.chrome&&window.chrome.webview;
addEventListener('contextmenu',e=>e.preventDefault());
let cb=null;
if(host)host.addEventListener('message',e=>{if(cb)cb(e.data)});
const bridge=host?{install(f){cb=f;host.postMessage('install')}}:null;
let ui;
if(q.get('view')==='setup'){document.title='FoodBank POS 설치';ui=mountSetup(app,{case:q.get('case')||'none',bridge:q.has('engine')?bridge:null});const s=q.get('at');if(s)ui.jump(s,q.get('way')||undefined,{prog:{pct:62,i:1}});if(q.has('auto'))setTimeout(()=>ui.jump('prep','new'),1500),setTimeout(()=>app.querySelector('.foot .p').click(),2500)}
else{document.title='FoodBank POS 관리 도구';ui=mountTool(app)}
// 창이 뜰 때 첫 단추에 초점 테두리가 보이지 않게 제목에서 시작한다.
addEventListener('focus',()=>{if(document.activeElement===document.body||document.activeElement.closest('.side'))app.querySelector('h2')?.focus()},{once:true});
document.fonts.ready.then(()=>host&&host.postMessage('ready fonts='+[...document.fonts].filter(f=>f.status==='loaded').length+' dpr='+devicePixelRatio+' inner='+innerWidth+'x'+innerHeight+' asta='+document.fonts.check('16px "Asta Sans Variable"','가')));

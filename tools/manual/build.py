# 설명서 만들기: content.py의 글과 shot/의 그림으로 docs/manual/staff.pdf, manager.pdf와 manual.json을 만든다.
#
#   python3 tools/manual/build.py           ← 두 설명서를 만들어 docs/manual에 둔다
#   python3 tools/manual/build.py --sheets  ← 쪽을 모아 본 그림도 tools/manual/out에 남긴다(눈으로 볼 때)
#
# 필요한 것과 고치는 방법은 README.md. 만드는 동안 쓰는 파일은 tools/manual/out에만 둔다(git에 넣지 않음).
import hashlib,html,json,os,re,shutil,sys
from concurrent.futures import ProcessPoolExecutor
from PIL import Image,ImageFilter
HERE=os.path.dirname(os.path.abspath(__file__)); ROOT=os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0,HERE)
import content,pdf
SHOT=HERE+'/shot/'; OUT=HERE+'/out'; DOCS=ROOT+'/docs/manual'
FONT=ROOT+'/web/src/fonts/asta-sans/'   # 화면과 같은 글꼴(저장소에 들어 있음)
CSS=open(HERE+'/style.css',encoding='utf-8').read()
BOOKS=((False,'staff'),(True,'manager'))
MARK=r'\s*\{(새|바뀜) (\d+\.\d+\.\d+)(?:\|((?:\{\{.+?\}\}|[^{}])+))?\}'   # 바뀐 곳 표시. 뜻은 README.md의 「바뀐 곳 표시하기」
changes=[]                                              # 이번 버전의 표시: (종류, 짧은 말, 자리 이름)
num=lambda v:tuple(map(int,v.split('.')))
def mark(m):
    """이번 버전의 표시만 꼬리표로 바꾼다. 지난 버전의 것은 저절로 사라진다."""
    kind,v,text=m[1],m[2],m[3]
    if num(v)>num(content.VERSION): sys.exit(f'{m[0].strip()}: 이 설명서({content.VERSION})보다 새 버전의 표시예요.')
    if v!=content.VERSION: return ''
    at=''
    if text: changes.append((kind,text,f'c{len(changes)+1}')); at=f' id="{changes[-1][2]}"'
    return f' <span class="tag {"new" if kind=="새" else "mod"}"{at}>{v} {"새 기능" if kind=="새" else "바뀜"}</span>'
def inl(t):
    t=re.sub(MARK,mark,html.escape(t,quote=False))
    if re.search(r'(?<!\{)\{\s*(새|바뀜)',t): sys.exit(f'바뀐 곳 표시를 잘못 적었어요. {{새 1.0.2|짧은 말}}처럼 적으세요: {t}')
    t=re.sub(r'\{\{(.+?)\}\}',lambda m:'<span class="ks">'+'<i>+</i>'.join(f'<kbd>{k}</kbd>' for k in m[1].split('+'))+'</span>',t)
    t=re.sub(r'\[\[(.+?)\]\]',r'<span class="btn">\1</span>',t)
    t=re.sub(r'\*\*(.+?)\*\*',r'<b>\1</b>',t)
    t=re.sub(r'`(.+?)`',r'<code>\1</code>',t)
    t=re.sub(r'\[([^\]]+)\]\((#\w+)\)',r'<a href="\2">\1</a>',t)
    return t
used={}
def crop(img,c,mask,out):
    im=Image.open(SHOT+img+'.jpg').convert('RGB')
    if im.size==(1527,789): im=im.crop((0,0,1527,760))
    W,H=im.size
    for x0,y0,x1,y1 in mask:
        b=tuple(int(v) for v in (x0*W/100,y0*H/100,x1*W/100,y1*H/100))
        im.paste(im.crop(b).resize((max(1,(b[2]-b[0])//26),max(1,(b[3]-b[1])//26))).resize((b[2]-b[0],b[3]-b[1]),Image.BICUBIC).filter(ImageFilter.GaussianBlur(7)),b)
    b=tuple(round(v) for v in (c[0]*W/100,c[1]*H/100,c[2]*W/100,c[3]*H/100))
    im=im.crop(b); name=f"{img}-{'-'.join(str(int(v)) for v in c)}.jpg"
    if name not in used:
        im.save(f'{out}/img/{name}',quality=88,optimize=True); used[name]=im.size
    return name,im.size
def fig(b,out):
    _,img,cap,marks,c,size,mask=b
    name,(w,h)=crop(img,c,mask,out)
    ms='';ls=''
    for k,x,y,t in marks:
        px=(x-c[0])/(c[2]-c[0])*100; py=(y-c[1])/(c[3]-c[1])*100
        assert -3<px<103 and -3<py<103,(img,k,px,py)
        ms+=f'<span class="mk" style="left:{px:.2f}%;top:{py:.2f}%">{k}</span>'
        ls+=f'<li><span class="mk">{k}</span><span>{inl(t)}</span></li>'
    alt=html.escape(re.sub(r'[*\[\]{}]','',re.sub(MARK,'',cap)))
    tall=' tall' if h>w*1.05 else ''
    return f'<figure class="{size}{tall}"><div class="fr"><img src="img/{name}" width="{w}" height="{h}" alt="{alt}">{ms}</div><figcaption><b>{inl(cap)}</b>'+(f'<ul class="lg">{ls}</ul>' if ls else '')+'</figcaption></figure>'
def block(b,out):
    k=b[0]
    if k=='p': return f'<p>{inl(b[1])}</p>'
    if k=='h': return f'<h3>{inl(b[1])}</h3>'
    if k=='steps': return '<ol class="st">'+''.join(f'<li>{inl(x)}</li>' for x in b[1])+'</ol>'
    if k=='list': return '<ul class="li">'+''.join(f'<li>{inl(x)}</li>' for x in b[1])+'</ul>'
    if k=='note': return f'<p class="note">{inl(b[1])}</p>'
    if k=='warn': return f'<p class="warn"><b class="wh">꼭 보세요</b>{inl(b[1])}</p>'
    if k=='box': return f'<div class="box"><b>{inl(b[1])}</b><ul class="li">'+''.join(f'<li>{inl(x)}</li>' for x in b[2])+'</ul></div>'
    if k=='row': return '<div class="row">'+''.join(block(x,out) for x in b[1])+'</div>'
    if k=='fig': return fig(b,out)
    if k=='dl': return '<dl>'+''.join(f'<div><dt>{inl(a)}</dt><dd>{inl(d)}</dd></div>' for a,d in b[1])+'</dl>'
    if k=='flow': return '<ol class="flow">'+''.join(f'<li><a href="#{i}"><b>{inl(a)}</b><span>{inl(t)}</span></a></li>' for a,t,i in b[1])+'</ol>'
    if k=='table':
        s=' class="stuck"' if len(b)>3 else ''
        h='<h3>막혔을 때</h3>' if s else ''
        f=lambda x:inl(x).replace('승인 요청','<em class="rq">승인 요청</em>') if x=='승인 요청' else (f'<em class="ok">{x}</em>' if x=='바로 돼요' else inl(x))
        return h+f'<div class="tw"><table{s} data-n="{len(b[1])}"><thead><tr>'+''.join(f'<th>{inl(x)}</th>' for x in b[1])+'</tr></thead><tbody>'+''.join('<tr>'+f'<th scope="row">{inl(r[0])}</th>'+''.join(f'<td>{f(x)}</td>' for x in r[1:])+'</tr>' for r in b[2])+'</tbody></table></div>'
    raise Exception(k)
def rng(s):
    r=[]
    for p in s.split(','):
        p=p.strip()[2:]; a,_,z=p.partition('-'); r.append((int(a,16),int(z or a,16)))
    return r
def pieces(text):
    """글에 나온 글자가 들어 있는 글꼴 조각(woff2)."""
    css=open(FONT+'index.css',encoding='utf-8').read(); chars={ord(c) for c in text}
    return {FONT+'files/'+re.search(r'files/([\w-]+\.woff2)',f)[1] for f in re.findall(r"@font-face \{.*?\}",css,re.S)
            if any(a<=c<=z for c in chars for a,z in rng(re.search(r'unicode-range: ([^;]+)',f)[1]))}
LOGO='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="2" width="9.5" height="9.5" rx="1.6" fill="#F7941C"/><rect x="12.5" y="2" width="9.5" height="9.5" rx="1.6" fill="#40AD49"/><rect x="2" y="12.5" width="9.5" height="9.5" rx="1.6" fill="#FFDD00"/><rect x="12.5" y="12.5" width="9.5" height="9.5" rx="1.6" fill="#237A33"/></svg>'
def page(M,name):
    """한 권의 HTML. 쓴 글자를 돌려준다(글꼴 고르기)."""
    who,S=content.build(M); out=f'{OUT}/{name}'
    os.makedirs(out+'/img'); used.clear(); changes.clear()
    title=f'FoodBank POS 설명서 {who}용'
    body='';diff=''
    for i,s in enumerate(S,1):
        seen=len(changes)
        body+=f'<section id="{s["id"]}"><header><h2><span class="no">{i}</span>{inl(s["title"])}</h2><p class="lead">{inl(s["lead"])}</p></header>'+''.join(block(b,out) for b in s['blocks'])+'</section>\n'
        diff+=''.join(f'<li><a href="#{at}"><span class="tag {"new" if k=="새" else "mod"}">{"새 기능" if k=="새" else "바뀜"}</span><span class="dt">{inl(html.unescape(t))}</span><span class="ds">{i}. {inl(s["nav"])}</span></a></li>' for k,t,at in sorted(changes[seen:],key=lambda c:body.index(f'id="{c[2]}"')))
    # 달라진 곳이 없으면 이 칸도 없다.
    if diff: diff=f'<aside class="diff"><div class="wrap"><h2>{content.VERSION}에서 달라진 곳</h2><ul>{diff}</ul></div></aside>\n'
    nav=''.join(f'<a href="#{s["id"]}"><i>{i}</i>{inl(s["nav"])}</a>' for i,s in enumerate(S,1))
    intro=('고객을 맞고 물품을 내주는 <b>담당자</b>를 위한 설명서예요. 처음이면 2번부터 4번까지 읽고 시작하세요.' if not M else
           '승인과 직원, PC까지 맡는 <b>책임자</b>를 위한 설명서예요. 창구와 고객, 상품, 기록도 모두 들어 있어 이 한 권이면 돼요.')
    doc=f'''<!DOCTYPE html>
<html lang="ko"><head><meta charset="utf-8"><title>{title}</title>
<style>
{CSS}</style></head><body>
<header class="top"><div class="wrap"><p class="br">{LOGO}FoodBank POS</p><h1>{who}용 설명서</h1><p>{intro}</p></div></header>
<nav aria-label="차례"><div class="wrap">{nav}</div></nav>
{diff}<main class="wrap">
{body}
<footer><p>그림 속 이름과 전화번호는 모두 지어낸 것이에요. {content.DATE}, {content.VERSION} 버전 기준이에요.</p></footer>
</main></body></html>'''
    if '—' in body or '–' in body: sys.exit(f'{name}: 글에 긴 줄표가 있어요. 문장으로 풀어 쓰세요.')
    open(out+'/index.html','w',encoding='utf-8').write(doc)
    return doc+'쪽0123456789',set(b[1] for s in S for b in figs(s['blocks']))
def figs(blocks):
    for b in blocks:
        if b[0]=='fig': yield b
        elif b[0]=='row': yield from figs(b[1])
sha=lambda p:hashlib.sha256(open(p,'rb').read()).hexdigest()
def source():
    """원본의 지문: 파일 이름과 내용. 시험(tools/release/manual.mjs)이 같은 방법으로 셈한다."""
    files={n:HERE+'/'+n for n in ['build.py','content.py','pdf.py','style.css']+['shot/'+f for f in os.listdir(SHOT)]}
    files|={'font/'+n:FONT+n for n in ['index.css']+['files/'+f for f in os.listdir(FONT+'files')]}
    return hashlib.sha256(''.join(f'{n} {sha(files[n])}\n' for n in sorted(files)).encode()).hexdigest()
if __name__=='__main__':
    shutil.rmtree(OUT,ignore_errors=True)
    text='';shots=set()
    for M,name in BOOKS: t,f=page(M,name); text+=t; shots|=f
    spare=sorted(set(f[:-4] for f in os.listdir(SHOT))-shots)
    if spare: print('쓰지 않는 그림:',', '.join(spare))
    pdf.print_fonts(sorted(pieces(text)),OUT)
    os.makedirs(DOCS,exist_ok=True)
    with ProcessPoolExecutor() as ex:
        for line in ex.map(pdf.make,[OUT]*2,[n for _,n in BOOKS],[DOCS]*2,['--sheets' in sys.argv]*2): print(line)
    json.dump({'version':content.VERSION,'source':source(),'files':{f'{n}.pdf':sha(f'{DOCS}/{n}.pdf') for _,n in BOOKS}},
              open(DOCS+'/manual.json','w',encoding='utf-8'),indent=2); open(DOCS+'/manual.json','a').write('\n')

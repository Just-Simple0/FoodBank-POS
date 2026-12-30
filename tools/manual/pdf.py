# 인쇄용 글꼴을 만들고 HTML을 PDF로 바꾼다. build.py가 부른다.
import os,re
from concurrent.futures import ProcessPoolExecutor
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools.merge import Merger
WEIGHTS=(400,700,800)
def _one(a):
    f,w,o=a; t=TTFont(f); t=instancer.instantiateVariableFont(t,{'wght':w}); t.flavor=None
    for k in ('GSUB','GPOS','GDEF','STAT','DSIG','vhea','vmtx','VORG'):
        if k in t: del t[k]
    t.save(o); return o
def print_fonts(files,out):
    """쓰는 글자의 조각만 모아 굵기 3개의 고정 글꼴로 합친다(PDF 도구는 굵기가 바뀌는 글꼴을 잘 다루지 못한다)."""
    d=out+'/font'; os.makedirs(d)
    with ProcessPoolExecutor() as ex: r=list(ex.map(_one,[(f,w,f'{d}/{w}-{os.path.basename(f)[:-6]}.ttf') for w in WEIGHTS for f in files]))
    for i,w in enumerate(WEIGHTS):
        m=Merger().merge(r[i*len(files):(i+1)*len(files)])
        for n in m['name'].names:
            if n.nameID in (1,16): n.string='Manual Print'
            if n.nameID==4: n.string=f'Manual Print {w}'
            if n.nameID==6: n.string=f'ManualPrint-{w}'
        m['OS/2'].usWeightClass=w; m.save(f'{d}/m{w}.ttf')
def make(out,name,docs,sheets):
    import weasyprint,pymupdf
    from weasyprint.text.fonts import FontConfiguration
    fc=FontConfiguration()
    ff=''.join(f"@font-face{{font-family:MP;font-weight:{w};src:url(file://{out}/font/m{w}.ttf)}}" for w in WEIGHTS)
    h=open(f'{out}/{name}/index.html',encoding='utf-8').read().replace('"Asta Sans Variable"','MP').replace('Consolas,"D2Coding",monospace','MP')
    # 한국어 낱말이 줄 끝에서 잘리지 않게 묶는다.
    word=lambda k:f'<x-k style="white-space:nowrap">{k[0]}</x-k>' if 1<len(k[0])<16 else k[0]
    a,b=h.split('<body>'); h=a+'<body>'+re.sub(r'>[^<]+<',lambda m:re.sub(r'[^\s<>&;]*[가-힣][^\s<>&;]*',word,m[0]),b)
    f=f'{docs}/{name}.pdf'
    weasyprint.HTML(string=h,base_url=f'{out}/{name}/').write_pdf(f,stylesheets=[weasyprint.CSS(string=ff,font_config=fc)],font_config=fc)
    doc=pymupdf.open(f)
    # 다른 글꼴이 섞였으면 우리 글꼴에 없는 글자가 있는 것이다.
    odd={x[3] for p in doc for x in p.get_fonts() if '+MP' not in x[3]}
    if sheets: _sheets(doc,f'{out}/{name}')
    return f'{name}.pdf {len(doc)}쪽 {os.path.getsize(f)//1024}KB'+(f' 다른 글꼴이 섞였어요: {odd}' if odd else '')
def _sheets(doc,to):
    from PIL import Image
    ims=[(lambda x:Image.frombytes('RGB',(x.width,x.height),x.samples))(p.get_pixmap(dpi=80)) for p in doc]
    w,h=ims[0].size
    for k in range(0,len(ims),8):
        s=Image.new('RGB',(w*4+30,h*2+10),'#888')
        for i,m in enumerate(ims[k:k+8]): s.paste(m,((i%4)*(w+10),(i//4)*(h+10)))
        s.save(f'{to}-{k//8}.png')

#!/bin/bash
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
umask 077
if ! command -v python3 >/dev/null 2>&1; then echo '[ERROR] Python 3 missing; brew install python'; exit 1; fi
exec python3 - "$@" <<'PY'
import os, sys, json, csv, html, shutil, subprocess, tempfile, hashlib, re
from pathlib import Path
from datetime import datetime
from collections import Counter
import argparse, stat, time, threading
from concurrent.futures import ThreadPoolExecutor, as_completed
p=argparse.ArgumentParser(); p.add_argument('--extra',action='append',default=[]); p.add_argument('--timeout',type=int,default=180); p.add_argument('--no-open',action='store_true'); p.add_argument('--full',action='store_true'); p.add_argument('--inventory-only',action='store_true'); p.add_argument('--incremental',action='store_true'); p.add_argument('--refresh',action='store_true'); p.add_argument('--jobs',type=int,default=4); p.add_argument('--no-cache',action='store_true'); p.add_argument('--output-dir',default='~/Downloads'); a=p.parse_args(); a.incremental=not a.no_cache
if not 1<=a.jobs<=32: p.error('--jobs must be 1..32')
if a.timeout<1: p.error('--timeout must be positive')
H=Path.home(); base=Path(a.output_dir).expanduser().resolve(); base.mkdir(parents=True,exist_ok=True)
out=Path(tempfile.mkdtemp(prefix='agent-security-'+datetime.now().strftime('%Y%m%d-%H%M%S-'),dir=base))
lock=threading.Lock()
for d in ('cisco','nvidia','logs'): (out/d).mkdir()
def log(s, quiet=False):
 with lock:
  if not quiet: print(s,flush=True)
  with (out/'logs/run.log').open('a') as f: f.write(s+'\n')
def dump(name,x): (out/name).write_text(json.dumps(x,ensure_ascii=False,indent=2),encoding='utf-8')
roots={
 'Global':['.agents/skills'], 'Claude':['.claude/skills','.claude/plugins'], 'Codex':['.codex/skills','.codex/plugins'], 'DeepSeek':['.dsh','.deepseek','.config/dsh','.config/deepseek-harness'], 'Kimi':['.kimi','.kimi-code','.config/kimi'], 'GLM/ZCode':['.glm','.zcode','.config/zcode'], 'WorkBuddy':['.workbuddy','.workbuddy-ai','.config/workbuddy'], 'CodeBuddy':['.codebuddy'], 'Cursor':['.cursor/skills','.cursor/plugins','.cursor/extensions'], 'Grok Build':['.grok','.config/grok'], 'Muse':['.muse','.config/muse'], 'OpenCode':['.config/opencode','.local/share/opencode'], 'Pi':['.pi/agent'], 'Oh My Pi':['.omp','.oh-my-pi'], 'Antigravity':['.gemini/skills','.gemini/config/skills','.gemini/config/plugins','.gemini/antigravity/skills'], 'Orca':['.orca','.config/orca'], 'Paseo':['.paseo','.config/paseo'], 'T3 Code':['.t3','.t3code','.config/t3code'], 'Qoder':['.qoder'], 'Trae':['.trae']}
apps={'Claude':['Claude'],'Codex':['Codex'],'DeepSeek':['DeepSeek','DeepSeek Harness'],'Kimi':['Kimi','Kimi Code'],'GLM/ZCode':['ZCode','GLM'],'WorkBuddy':['WorkBuddy'],'CodeBuddy':['CodeBuddy'],'Cursor':['Cursor'],'Grok Build':['Grok','Grok Build'],'Muse':['Muse','Muse Code'],'OpenCode':['OpenCode','opencode'],'Pi':['Pi','Pi Desktop'],'Oh My Pi':['Oh My Pi'],'Antigravity':['Antigravity','Google/Antigravity'],'Orca':['Orca'],'Paseo':['Paseo'],'T3 Code':['T3 Code','T3Code','t3code'],'Qoder':['Qoder'],'Trae':['Trae']}
for agent,names in apps.items(): roots[agent]+= ['Library/Application Support/'+n for n in names]
for env,agent in [('CODEX_HOME','Codex'),('CLAUDE_CONFIG_DIR','Claude'),('PI_CODING_AGENT_DIR','Pi'),('OPENCODE_CONFIG_DIR','OpenCode'),('XDG_CONFIG_HOME','OpenCode')]:
 if os.environ.get(env): roots[agent].append(str(Path(os.environ[env])/ 'opencode') if env=='XDG_CONFIG_HOME' else os.environ[env])
# Default: explicit skill roots only; broad application trees require --full.
if not a.full:
 roots={
 'Global':['.agents/skills'], 'Claude':['.claude/skills'], 'Codex':['.codex/skills'],
 'DeepSeek':['.dsh/skills'], 'Kimi':['.kimi-code/skills','.kimi/skills'],
 'GLM/ZCode':['.zcode/skills'], 'WorkBuddy':['.workbuddy/skills','.workbuddy-ai/skills'],
 'CodeBuddy':['.codebuddy/skills'], 'Cursor':['.cursor/skills'], 'Grok Build':['.grok/skills'],
 'Muse':['.config/muse/skills'], 'OpenCode':['.config/opencode/skills','.config/opencode/skill'],
 'Pi':['.pi/agent/skills'], 'Oh My Pi':['.omp/skills','.omp/agent/skills'],
 'Antigravity':['.gemini/skills','.gemini/config/skills','.gemini/antigravity/skills'],
 'Orca':['.orca/skills'], 'Paseo':['.paseo/skills'], 'T3 Code':['.t3/skills'],
 'Qoder':['.qoder/skills'], 'Trae':['.trae/skills']}
 for env,agent in [('CODEX_HOME','Codex'),('CLAUDE_CONFIG_DIR','Claude'),('PI_CODING_AGENT_DIR','Pi'),('OPENCODE_CONFIG_DIR','OpenCode')]:
  if os.environ.get(env): roots[agent].append(str(Path(os.environ[env])/'skills'))
 if os.environ.get('XDG_CONFIG_HOME'): roots['OpenCode'].append(str(Path(os.environ['XDG_CONFIG_HOME'])/'opencode/skills'))
roots={'CC Switch':['.cc-switch/skills'],**roots}
roots['Custom']=[x for x in a.extra if Path(x).expanduser().resolve()!= (H/'.cc-switch/skills').resolve()]
coverage=[]; assets={}; manifests={}; errors=[]
prune={'.git','cache','caches','code cache','gpucache','logs','log','sessions','session','history','indexeddb','local storage','service worker','crashpad','telemetry','cookies','blob_storage','dist','build','__pycache__','workspaceStorage'.lower()}
if not a.full: prune.add('.system')
if a.full: prune -= {'cache','caches','history'}
manifest_names={'plugin.json','marketplace.json','mcp.json','.mcp.json','hooks.json','extension.json','package.json','opencode.json','opencode.jsonc','settings.json','config.toml'}
def category(path,agent,root):
 parts={v.lower() for v in path.parts}
 if parts & {'cache','caches','backup','backups','history','versions','archive','archives','node_modules'}: return '缓存/历史候选'
 if parts & {'plugins','extensions','marketplace'}: return '插件附带候选'
 if parts & {'builtin','builtins','bundled','system','.system','default-skills'}: return '内置候选'
 if agent in {'CC Switch','Custom'} or root.name.lower() in {'skills','skill'}: return '用户目录候选'
 return '未分类'
# Hash all regular file bytes, relative paths, types and permission bits.
# Links/special files cannot be safely equated across directories: do not deduplicate/cache.
def fingerprint(path):
 h=hashlib.sha256()
 try:
  for d,dirs,files in os.walk(path,followlinks=False,onerror=lambda e: (_ for _ in ()).throw(e)):
   for name in sorted(dirs+files):
    q=Path(d)/name; st=q.lstat(); rel=q.relative_to(path).as_posix()
    if not (stat.S_ISDIR(st.st_mode) or stat.S_ISREG(st.st_mode)): return None
    h.update(json.dumps([rel,st.st_mode,st.st_size if stat.S_ISREG(st.st_mode) else 0],ensure_ascii=True).encode()+b'\0')
    if stat.S_ISREG(st.st_mode):
     with q.open('rb') as f:
      for chunk in iter(lambda:f.read(1024*1024),b''): h.update(chunk)
   dirs.sort()
  return h.hexdigest()
 except OSError: return None
for agent,paths in roots.items():
 for raw in paths:
  root=Path(raw).expanduser(); root=root if root.is_absolute() else H/root
  c={'agent':agent,'path':str(root),'status':'OK','skills':0,'warnings':[]}; coverage.append(c)
  def warn(msg):
   c['warnings'].append(msg); log('[WARN] '+msg, quiet=True)
  try:
   if not root.is_dir(): c['status']='MISSING'; continue
   log(f'[DISCOVER] {agent}: {root}', quiet=True)
   seen=set(); found=set(); stack=[root]
   while stack:
    d=stack.pop()
    try:
     real=d.resolve(strict=True)
     if real in seen: continue
     seen.add(real)
     if real==out or out in real.parents: continue
     for x in d.iterdir():
      try:
       if x.name in {'SingletonLock','SingletonCookie','SingletonSocket','RunningChromeVersion'}: continue
       if x.is_symlink() and not x.exists(): warn(f'失效链接 {x}'); continue
       if x.is_dir():
        if x.name.lower() not in prune: stack.append(x)
       elif x.name.lower()=='skill.md':
        key=str(x.parent.resolve(strict=True)); found.add(key)
        item=assets.setdefault(key,{'path':key,'agents':set(),'aliases':set(),'categories':set()}); item['agents'].add(agent); item['aliases'].add(str(x.parent)); item['categories'].add(category(x.parent,agent,root))
       elif x.name.lower() in manifest_names:
        key=str(x.resolve(strict=True)); manifests.setdefault(key,set()).add(agent)
      except (OSError,RuntimeError) as e: warn(f'{x}: {e}')
    except (OSError,RuntimeError) as e: warn(f'{d}: {e}')
   c['skills']=len(found)
   if c['warnings']: c['status']='PARTIAL'
   elif not found: c['status']='EMPTY'
   log(f'[INFO] {agent}: {len(found)} Skills ({c["status"]})', quiet=True)
  except Exception as e: c['status']='ERROR'; warn(str(e))
unique={}
for item in assets.values():
 digest=fingerprint(Path(item['path'])); item['digest']=digest
 key=digest or 'path:'+item['path']
 if key in unique:
  target=unique[key]
  for field in ('agents','aliases','categories'): target[field].update(item[field])
  target['copies'].append(item['path'])
 else:
  item['copies']=[item['path']]; unique[key]=item
items=list(unique.values())
for item in items:
 for field in ('agents','aliases','categories'): item[field]=sorted(item[field])
 item['id']=hashlib.sha256((item['digest'] or item['path']).encode()).hexdigest()[:24]
items.sort(key=lambda x:x['path'])
dump('inventory.json',{'skills':items,'plugin_config_candidates_not_audited':[{'path':k,'agents':sorted(v)} for k,v in sorted(manifests.items())]}); dump('coverage.json',coverage)
log('\n━━━━ Skills 盘点 ━━━━')
log(f'物理目录 {len(assets)}  |  内容唯一项 {len(items)}')
agent_counts=Counter(agent for item in items for agent in item['agents'])
for agent in roots:
 rows=[c for c in coverage if c['agent']==agent and c['status']!='MISSING']
 if not rows: continue
 count=agent_counts[agent]
 problems=sum(len(c['warnings']) for c in rows)
 if problems or any(c['status']=='ERROR' for c in rows): mark=' ⚠️ 目录异常'
 else: mark=''
 log(f'{agent:<16} {count:>5}'+mark)
unknown=sum(not item['digest'] for item in items)
if unknown: log(f'⚠️ {unknown} 项无法安全计算指纹，已保留独立扫描')
log('分类（路径推断，可重叠）：'+ ' / '.join(f'{k} {v}' for k,v in Counter(c for item in items for c in item['categories']).items()))
if a.inventory_only:
 log('⚠️ 盘点存在异常（未执行安全扫描）' if unknown or any(c['status'] in {'PARTIAL','ERROR'} for c in coverage) else '✅ 盘点完成（未执行安全扫描）'); log('📄 '+str(out/'inventory.json')); sys.exit(0)
engines={'cisco':('skill-scanner',['--use-behavioral']),'nvidia':('skillspector',['--no-llm'])}
levels={'CRITICAL':5,'HIGH':4,'MEDIUM':3,'MODERATE':3,'LOW':2,'INFO':1,'INFORMATIONAL':1,'NONE':0,'SAFE':0,'CLEAN':0}
def findings(data):
 result=[]; recognized=False
 def walk(x):
  nonlocal recognized
  if isinstance(x,dict):
   for k,v in x.items():
    if k.lower() in ('findings','issues','vulnerabilities','violations','risks') and isinstance(v,list): recognized=True
   sev=next((v.upper() for k,v in x.items() if k.lower() in ('severity','risk_level','risklevel') and isinstance(v,str) and v.upper() in levels),None)
   if sev is not None:
    recognized=True
    if levels[sev]>0: result.append((sev,str(x.get('title') or x.get('rule_id') or x.get('id') or x.get('category') or x.get('message') or '详见原始 JSON')[:500]))
   for v in x.values(): walk(v)
  elif isinstance(x,list):
   for v in x: walk(v)
 walk(data); return recognized,list(dict.fromkeys(result))
results=[]; details=[]
cache=H/'agent-security-reports'/'.scan-cache'
if a.incremental: cache.mkdir(mode=0o700,parents=True,exist_ok=True)
versions={}
if a.incremental:
 for engine,(cmd,flags) in engines.items():
  try:
   exe=shutil.which(cmd)
   v=subprocess.run([exe,'--version'],capture_output=True,timeout=10,check=True)
   versions[engine]=hashlib.sha256(v.stdout+v.stderr+Path(exe).read_bytes()).hexdigest()
  except Exception: pass
def scan_engine(item,engine):
 started=time.monotonic(); cmd,flags=engines[engine]
 local_details=[]; local_errors=[]; row={'skill':Path(item['path']).name}
 dest=out/engine/(item['id']+'.json'); logfile=out/'logs'/(item['id']+'_'+engine+'.log'); status='ERROR'; severity='UNKNOWN'; rc=None; hit=False
 try:
  exe=shutil.which(cmd)
  if not exe: raise RuntimeError('扫描器未安装: '+cmd)
  cached=None
  if a.incremental and item['digest'] and engine in versions:
   key=hashlib.sha256(json.dumps([2,item['digest'],item['path'],engine,versions[engine],flags]).encode()).hexdigest()
   cached=cache/(key+'.json')
  hit=False
  if cached and not a.refresh and cached.is_file():
   try:
    if datetime.now().timestamp()-cached.stat().st_mtime < 86400*7:
     data=json.loads(cached.read_text()); recognized,fs=findings(data)
     if recognized:
      shutil.copyfile(cached,dest); rc=0; hit=True; logfile.write_text('CACHE HIT\n'); log(f'[CACHE] {engine}', quiet=True)
   except (OSError,ValueError): pass
  if not hit:
   with logfile.open('wb') as f:
    cp=subprocess.run([exe,'scan',item['path'],*flags,'--format','json','--output',str(dest)],stdout=f,stderr=subprocess.STDOUT,timeout=max(1,a.timeout),cwd=out)
   rc=cp.returncode
   if not dest.is_file(): raise RuntimeError(f'未生成 JSON (exit={rc})')
   data=json.loads(dest.read_text(encoding='utf-8')); recognized,fs=findings(data)
   if cached and rc==0 and recognized and fingerprint(Path(item['path']))==item['digest']:
    try:
     with tempfile.NamedTemporaryFile(dir=cache,delete=False) as f: f.write(dest.read_bytes()); tmp=f.name
     os.replace(tmp,cached)
    except OSError: pass
  for sev,msg in fs: local_details.append({'id':item['id'],'skill':row['skill'],'engine':engine,'severity':sev,'finding':msg,'path':item['path']})
  if fs: severity=max((x[0] for x in fs),key=lambda x:levels[x])
  elif recognized: severity='NONE'
  status='OK' if rc==0 and recognized else ('UNRECOGNIZED' if rc==0 else 'NONZERO')
  if status!='OK': log(f'[WARN] {engine}: {status}, exit={rc}; 人工检查原始报告', quiet=True)
 except subprocess.TimeoutExpired: status='TIMEOUT'; log(f'[ERROR] {engine}: 超时，继续', quiet=True)
 except Exception as e: log(f'[ERROR] {engine}: {e}；继续', quiet=True); local_errors.append({'id':item['id'],'engine':engine,'error':str(e)})
 return {'engine':engine,'severity':severity,'status':status,'exit':rc,'hit':hit,'seconds':round(time.monotonic()-started,2),'details':local_details,'errors':local_errors}
def finish_item(item, rr):
 row={'id':item['id'],'skill':Path(item['path']).name,'path':item['path'],'agents':', '.join(item['agents'])}
 for engine,r in rr.items():
  row[engine]=r['severity']; row[engine+'_status']=r['status']; row[engine+'_exit']=r['exit']; row[engine+'_seconds']=r['seconds']; row[engine+'_cached']=r['hit']; details.extend(r['details']); errors.extend(r['errors'])
 high=sum(levels.get(row[e],-1)>=4 for e in engines)
 incomplete=any(row[e+'_status']!='OK' for e in engines)
 row['verdict']='双引擎高危' if high==2 else '单引擎高危' if high==1 else '未完成审计' if incomplete else '发现风险' if any(levels.get(row[e],-1)>0 for e in engines) else '未报告风险'
 row['incomplete']=incomplete; results.append(row); dump('results.json',results)
 icon='❌' if high or incomplete else '⚠️' if row['verdict']=='发现风险' else '✅'
 def fmt(e):
  r=rr[e]; return f'{e.upper()} {r["severity"]}/{r["status"]} {r["seconds"]:.1f}s'+(' (缓存)' if r['hit'] else '')
 done=len(results); elapsed=time.monotonic()-scan_start; pct=done/max(1,len(items))*100; eta=elapsed/done*(len(items)-done)
 log(f'{icon} [{done:>{len(str(len(items)))}}/{len(items)} {pct:5.1f}%] {row["skill"]} | '+ ' | '.join(fmt(e) for e in engines)+f' | {row["verdict"]} | 已耗时 {elapsed:.0f}s / 预计剩余 {eta:.0f}s')
scan_start=time.monotonic(); pending={}; interrupted=False
log(f'🚀 双引擎扫描 | {len(items)} Skills | 最大并发 {a.jobs} 个引擎任务 | 缓存 {"开启" if a.incremental else "关闭"}')
# A single global worker pool bounds total concurrent scanner processes.
pool=ThreadPoolExecutor(max_workers=a.jobs)
futures={}
try:
 for item in items:
  for e in engines: futures[pool.submit(scan_engine,item,e)]=(item,e)
 for f in as_completed(futures):
  item,e=futures[f]; rr=pending.setdefault(item['id'],{})
  try: rr[e]=f.result()
  except Exception as exc: rr[e]={'engine':e,'severity':'UNKNOWN','status':'ERROR','exit':None,'hit':False,'seconds':0,'details':[],'errors':[{'id':item['id'],'engine':e,'error':str(exc)}]}
  if len(rr)==len(engines): finish_item(item,rr)
except KeyboardInterrupt:
 interrupted=True; log('⚠️ 已请求中断；取消排队任务，正在运行的任务将结束或超时；有效缓存保留。')
 for f in futures: f.cancel()
finally: pool.shutdown(wait=True)
if interrupted: log(f'⚠️ 部分报告：已汇总 {len(results)}/{len(items)} 项；下次运行可复用成功缓存。')
log('━━━━ 引擎耗时 TOP 10（不含缓存） ━━━━')
for sec,skill,engine in sorted([(r[e+'_seconds'],r['skill'],e) for r in results for e in engines if not r[e+'_cached']],reverse=True)[:10]: log(f'{sec:7.1f}s  {engine.upper():7}  {skill}')
def writecsv(name,rows,fields):
 with (out/name).open('w',encoding='utf-8-sig',newline='') as f:
  w=csv.DictWriter(f,fieldnames=fields); w.writeheader()
  for r in rows: w.writerow({k:("'"+v if isinstance(v,str) and v.startswith(('=','+','-','@','\t','\r')) else v) for k,v in r.items()})
fields=['id','skill','path','agents','cisco','cisco_status','cisco_exit','nvidia','nvidia_status','nvidia_exit','cisco_seconds','nvidia_seconds','cisco_cached','nvidia_cached','verdict','incomplete']; writecsv('results.csv',results,fields); writecsv('findings.csv',details,['id','skill','engine','severity','finding','path']); dump('results.json',results); dump('errors.json',errors)
counts=Counter(r['verdict'] for r in results); missing=sum(c['status']=='MISSING' for c in coverage); incomplete=sum(r['incomplete'] for r in results)
summary=f'已汇总 {len(results)}/{len(items)} 项；扫描耗时 {time.monotonic()-scan_start:.1f} 秒；发现 {len(assets)} 个物理目录、{len(items)} 个内容唯一 Skills；{missing} 个候选目录不存在；{incomplete} 个 Skill 审计不完整；{len(manifests)} 个插件/配置候选仅盘点。'
(out/'summary.md').write_text('# Agent 安全扫描\n\n'+summary+'\n\n'+'\n'.join(f'- {k}: {v}' for k,v in counts.items())+'\n\n未报告风险不代表安全。插件配置仅盘点；详见 coverage.json。\n',encoding='utf-8')
e=lambda x:html.escape(str(x))
def display_cell(k,v):
 if k=='verdict': return ('✅ ' if v=='未报告风险' else '⚠️ ' if v=='发现风险' else '❌ ')+str(v)
 if k in ('cisco_status','nvidia_status'): return ('✅ ' if v=='OK' else '❌ ')+str(v)
 if k in ('cisco','nvidia','severity'):
  return ('✅ ' if levels.get(v,-1)==0 else '⚠️ ' if 0<levels.get(v,-1)<4 else '❌ ')+str(v)
 return str(v)
def table(rows,cols): return '<table><thead><tr>'+''.join('<th>'+e(k)+'</th>' for k in cols)+'</tr></thead><tbody>'+''.join('<tr>'+''.join('<td>'+e(display_cell(k,r.get(k,'')))+'</td>' for k in cols)+'</tr>' for r in rows)+'</tbody></table>'
body='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Agent 安全审计</title><style>body{font:15px system-ui;margin:36px;color:#172332}table{border-collapse:collapse;width:100%;font-size:13px}td,th{padding:8px;border:1px solid #ddd;text-align:left;overflow-wrap:anywhere}th{background:#edf1f5}h2{margin-top:32px}a{color:#145c9e}</style><h1>Agent 安全审计</h1><p>'+e(summary)+'</p><p>未报告风险不代表安全。插件代码、MCP、运行时行为未完整审计。</p><p><a href="results.csv">结果 CSV</a> · <a href="findings.csv">风险明细 CSV</a> · <a href="inventory.json">资产清单</a> · <a href="coverage.json">目录覆盖</a> · <a href="logs/run.log">运行日志</a></p><h2>风险汇总</h2>'+e(dict(counts))+'<h2>双引擎结果</h2>'+table(sorted(results,key=lambda r:(-max(levels.get(r[x],-1) for x in engines),not r['incomplete'])),['skill','agents','cisco','cisco_status','nvidia','nvidia_status','cisco_seconds','nvidia_seconds','cisco_cached','nvidia_cached','verdict','incomplete','path'])+'<h2>发现项</h2>'+table(details,['skill','engine','severity','finding','path'])+'<h2>目录覆盖</h2>'+table(coverage,['agent','path','status','skills','warnings'])+'</html>'
(out/'index.html').write_text(body,encoding='utf-8'); log('\n━━━━ 安全扫描汇总 ━━━━'); log(summary)
for verdict in ('未报告风险','发现风险','单引擎高危','双引擎高危','未完成审计'):
 log(('✅' if verdict=='未报告风险' else '⚠️' if verdict=='发现风险' else '❌')+f' {verdict}: {counts[verdict]}')
log('未报告风险不代表安全。'); log('📄 '+str(out/'index.html'))
if not a.no_open and shutil.which('open'): subprocess.run(['open',str(out/'index.html')],check=False)
if interrupted: sys.exit(130)
PY

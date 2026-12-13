#!/bin/bash
# macOS Skills consolidation: conservative, opt-in, reversible.
exec python3 - "$@" <<'PY'
import argparse, os, sys, stat, hashlib, shutil, datetime, pathlib, json
P=pathlib.Path
p=argparse.ArgumentParser()
g=p.add_mutually_exclusive_group(); g.add_argument('--dry-run',action='store_true'); g.add_argument('--apply',action='store_true')
p.add_argument('--extra',action='append',default=[])
a=p.parse_args(); home=P.home(); master=home/'.cc-switch/skills'
os.umask(0o077)
report=home/'skills-reports'/(datetime.datetime.now().strftime('%Y%m%d-%H%M%S')+'-'+str(os.getpid())); report.mkdir(parents=True)
counts={}; records=[]
def log(status,path,msg=''):
    counts[status]=counts.get(status,0)+1
    row={'status':status,'path':str(path),'message':str(msg)}; records.append(row)
    line=f'[{status}] {path} {msg}'; print(line,flush=True)
    with (report/'unify.log').open('a') as f: f.write(line+'\n')
def present(x): return os.path.lexists(x)
def excluded(n): return n.startswith(('.', 'arkcli-', 'byted-')) or n in {'codex-primary-runtime','claude-ban-clean','claude-cleanup'}
def signature(root):
    if root.is_symlink(): raise ValueError('根目录是软链接')
    result={}
    def visit(d):
        for x in sorted(d.iterdir()):
            s=x.lstat(); key=str(x.relative_to(root)); mode=stat.S_IMODE(s.st_mode)
            if x.is_symlink(): raise ValueError('存在内部软链接: '+key)
            if hasattr(os,'listxattr') and os.listxattr(x): raise ValueError('存在扩展属性，保留原样: '+key)
            if stat.S_ISDIR(s.st_mode): result[key]=('dir',mode); visit(x)
            elif stat.S_ISREG(s.st_mode):
                if s.st_nlink != 1: raise ValueError('存在硬链接: '+key)
                h=hashlib.sha256()
                with x.open('rb') as f:
                    for b in iter(lambda:f.read(1024*1024),b''): h.update(b)
                result[key]=('file',mode,h.hexdigest())
            else: raise ValueError('特殊文件: '+key)
    visit(root); return stat.S_IMODE(root.stat().st_mode),result
# Only the ten explicitly selected, previously discussed common skills.
common='agent-browser find-docs docx pdf pptx xlsx frontend-design skill-creator web-design-guidelines webapp-testing'.split()
roots=['.claude/skills','.agents/skills','.codex/skills','.cursor/skills','.config/opencode/skills','.pi/agent/skills','.gemini/config/skills','.grok/skills','.kimi/skills','.kimi-code/skills','.zcode/skills','.glm/skills','.deepseek/skills','.dsh/skills','.workbuddy/skills','.codebuddy/skills','.omp/skills','.oh-my-pi/skills','.muse/skills','.config/muse/skills','.orca/skills','.paseo/skills','.t3code/skills']
print('MODE:', 'APPLY' if a.apply else 'DRY RUN', '\nMASTER:',master,flush=True)
if not master.is_dir(): log('ERROR',master,'主仓库不存在'); sys.exit(1)
# Do not modify the master or distribute new skills automatically. Existing identical copies only.
seen=set(); master_real=master.resolve()
for raw in [home/r for r in roots]+[P(r).expanduser() for r in a.extra]:
    try:
        if not raw.is_dir(): log('WARN',raw,'目录不存在或不可访问'); continue
        d=raw.resolve()
        if d==master_real or d in seen: log('SKIP',raw,'重复物理目录'); continue
        seen.add(d); entries=sorted(d.iterdir())
    except Exception as e: log('ERROR',raw,e); continue
    for target in entries:
        name=target.name; source=master/name
        try:
            if excluded(name): log('SKIP',target,'独立管理或待审计'); continue
            if target.is_symlink():
                if not target.exists(): log('WARN',target,'失效软链接')
                elif target.resolve()==source.resolve(): log('SHARED',target,'已共享')
                else: log('KEEP',target,'其他来源软链接，保持原样')
                continue
            if not target.is_dir() or not (target/'SKILL.md').is_file(): continue
            if not source.is_dir() or source.is_symlink() or not (source/'SKILL.md').is_file(): log('KEEP',target,'主仓库无对应实体 Skill'); continue
            if signature(source)!=signature(target): log('CONFLICT',target,'内容或权限不同，保留'); continue
            if not a.apply: log('PLAN',target,'可转换为 '+str(source)); continue
            # Backup by moving on the same filesystem; never overwrite an existing destination.
            try: relative=d.relative_to(home)
            except ValueError: relative=P('external')/hashlib.sha256(str(d).encode()).hexdigest()[:16]
            backup=report/'backup'/relative/name; backup.parent.mkdir(parents=True,exist_ok=True)
            if present(backup): raise FileExistsError(str(backup))
            # Recheck immediately before mutation. User should stop agents and sync tools first.
            if signature(source)!=signature(target): log('CONFLICT',target,'内容发生变化'); continue
            target.rename(backup)
            try: target.symlink_to(source,target_is_directory=True)
            except Exception:
                if not present(target): backup.rename(target)
                else: log('ERROR',target,'目标被占用，原件保留于 '+str(backup))
                raise
            log('OK',target,'原件备份: '+str(backup))
        except ValueError as e: log('KEEP',target,e)
        except Exception as e: log('ERROR',target,e)
with (report/'report.json').open('w') as f: json.dump({'mode':'apply' if a.apply else 'dry-run','counts':counts,'records':records},f,ensure_ascii=False,indent=2)
print('\n汇总:',json.dumps(counts,ensure_ascii=False),'\n报告:',report)
PY

// Disposable runner only. Never collect argv, process names or unrestricted proc listings.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';

const read = p => readFile(p,'utf8');
const positive = /^[1-9][0-9]*$/;

// Same reader on the runner and, if procfs access is restricted, in the private
// container namespace. Only emit decimal counters. Field 22 is starttime after
// removing the pid and parenthesized comm (which may itself contain spaces or ')').
const counters = String.raw`
function line(file,   s,n) {
  n=(getline s < file); close(file)
  if(n<0) denied=1
  return n==1 ? s : ""
}
function ticks(base,   s,a) {
  s=line(base "stat")
  if (!sub(/^[0-9]+ \(.*\) /,"",s)) return ""
  split(s,a," "); return a[20]
}
function sample(p,  base,start,f,n,s,a,id,anon,shared,file,rss) {
  base="/proc/" p "/"
  if (line(base "cgroup")!=group) return 0
  start=ticks(base)
  if (start !~ /^[0-9]+$/) return 0
  f=base "status"
  while ((n=(getline s < f))>0) {
    if (s ~ /^NSpid:/) {
      if (split(s,a," ") == depth+1 && a[2]==p) id=a[depth+1]
    } else if (s ~ /^(RssAnon|RssShmem|RssFile|VmRSS):[ \t]+[0-9]+[ \t]+kB$/) {
      split(s,a," ")
      if(a[1]=="RssAnon:") anon=a[2]
      if(a[1]=="RssShmem:") shared=a[2]
      if(a[1]=="RssFile:") file=a[2]
      if(a[1]=="VmRSS:") rss=a[2]
    }
  }
  close(f)
  if(n<0) denied=1
  if (!id || anon=="" || shared=="" || file=="" || rss=="") return 0
  if (ticks(base)!=start || line(base "cgroup")!=group) return 0
  print id,start,anon,shared,file,rss
  return 1
}
BEGIN {
  if (depth==1) {
    split(line("/proc/self/stat"),me," ")
    if(line("/proc/1/cgroup")!=group || line("/proc/self/cgroup")!=group) exit 2
  }
  while ((r=(getline p < members))>0) {
    if (p !~ /^[1-9][0-9]*$/ || p==me[1] || seen[p]++) continue
    denied=0
    if(!sample(p)) {
      dropped++
      if(denied && systemCheck(p)) restricted++
    }
  }
  close(members)
  if (r<0) exit 3
  print "counts",dropped+0,restricted+0
}
function systemCheck(p) {
  return line("/proc/" p "/cgroup")==group
}`;

export async function openBackendReader(container,command) {
  assert.equal(container,'supabase_db_wiki-packet13-r2-clean158');
  assert.equal(process.env.GITHUB_REPOSITORY,'Yu-HsH/wiki');
  assert.equal(process.env.GITHUB_REF,'refs/heads/investigate/s5-db78-load-20261211');
  assert.ok(!process.env.DOCKER_HOST || process.env.DOCKER_HOST==='unix:///var/run/docker.sock');
  const format='{{.Id}} {{.State.Pid}} {{.HostConfig.Memory}} {{.HostConfig.PidMode}}';
  const [id,pid,limit,mode='']=(await command('docker',['inspect','--format',format,container])).trim().split(' ');
  assert.ok(/^[0-9a-f]{64}$/.test(id) && positive.test(pid) && limit==='536870912' && ['', 'private'].includes(mode));
  let local=false, group, root;
  try {
    group=(await read('/proc/'+pid+'/cgroup')).trim();
    assert.ok(group.startsWith('0::/') && !group.includes('\n'));
    const dir=group.slice(3);
    root=path.resolve('/sys/fs/cgroup','.'+dir);
    assert.ok(root==='/sys/fs/cgroup'+dir && [id,'docker-'+id+'.scope'].includes(path.basename(root)));
    assert.equal(Number(await read(root+'/memory.max')),536870912);
  } catch(error) {
    if(!['EPERM','EACCES','ENOENT'].includes(error.code)) throw error;
    local=true;
  }
  async function snapshot() {
    const atMs=Date.now();
    const args=['-v','group='+(local?'0::/':group),'-v','depth='+(local?1:2),
      '-v','members='+(local?'/sys/fs/cgroup':root)+'/cgroup.procs',counters];
    let result;
    try {
      result=local ? await command('docker',['exec',id,'awk',...args]) : await command('awk',args);
    } catch {
      if(!local) { local=true; return snapshot(); }
      throw Error('Isolated DB process counters unavailable');
    }
    const endedAtMs=Date.now();
    const lines=result.trim().split('\n');
    const totals=/^counts (\d+) (\d+)$/.exec(lines.pop());
    assert.ok(totals,'Invalid DB counter summary');
    if(!local && (+totals[2] || !lines.length)) { local=true; return snapshot(); }
    const processes=[],seen=new Set();
    let dropped=Number(totals[1]);
    for(const line of lines) {
      const fields=line.split(' ').map(Number);
      assert.ok(fields.length===6 && fields.every(n=>Number.isSafeInteger(n) && n>=0));
      const [pid,startedTicks,anonKiB,sharedKiB,fileKiB,rssKiB]=fields;
      if(!pid || seen.has(pid)) { dropped++; continue; }
      seen.add(pid);
      processes.push({pid,startedTicks,anonKiB,sharedKiB,fileKiB,rssKiB});
    }
    assert.ok(seen.has(1),'Missing isolated DB init process');
    return {atMs,endedAtMs,processes,dropped};
  }
  return snapshot;
}

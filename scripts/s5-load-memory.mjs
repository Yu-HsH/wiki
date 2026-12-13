// Read counters only for the identified local DB container on the disposable runner.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';

const read = p => readFile(p,'utf8');
const pairs = data => Object.fromEntries(data.trim().split('\n').map(s=>{
  const [k,v]=s.trim().split(/\s+/);
  return [k,Number(v)];
}));
export async function monitorMemory(container, command) {
  assert.equal(container,'supabase_db_wiki-packet13-r2-clean158');
  assert.equal(process.env.GITHUB_REPOSITORY,'Yu-HsH/wiki');
  assert.equal(process.env.GITHUB_REF,'refs/heads/investigate/s5-db78-load-20261211');
  const [id,pid] = (await command('docker',['inspect','--format','{{.Id}} {{.State.Pid}}',container])).trim().split(' ');
  assert.match(id,/^[0-9a-f]{64}$/);
  assert.match(pid,/^[1-9][0-9]*$/);
  const group=(await read('/proc/'+pid+'/cgroup')).split('\n').find(line=>line.startsWith('0::'))?.slice(3);
  assert.ok(group?.includes(id));
  const root=path.resolve('/sys/fs/cgroup','.'+group);
  assert.ok(root.startsWith('/sys/fs/cgroup/') && root.includes(id));
  const readGroup = key=>read(path.join(root,key));
  assert.equal(Number(await readGroup('memory.max')),536870912);
  return async ()=>{
    const [now,events,stat,tasks,swap] = await Promise.all(['memory.current','memory.events','memory.stat','pids.current','memory.swap.current'].map(readGroup));
    const {anon,file,shmem,inactive_file,active_file,kernel,slab}=pairs(stat);
    const e=pairs(events);
    assert.ok(Number.isFinite(e.oom_kill) && Number.isFinite(e.oom));
    return {atMs:Date.now(),current:Number(now),events:e,pids:Number(tasks),swap:Number(swap),
      anon,file,shmem,inactive_file,active_file,kernel,slab};
  };
}

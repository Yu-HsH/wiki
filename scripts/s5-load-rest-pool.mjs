// Disposable Actions stack only. Keep local REST settings in memory and out of command lines/logs.
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {isDeepStrictEqual} from 'node:util';

export function prepareRestConfiguration(info,db,pool) {
  assert.ok([4,6,10].includes(pool));
  const name='supabase_rest_wiki-packet13-r2-clean158';
  assert.equal(info.Name,'/'+name);
  assert.equal(db.Name,'/supabase_db_wiki-packet13-r2-clean158');
  assert.ok(/^sha256:[0-9a-f]{64}$/.test(info.Image));
  assert.ok(/^(public\.ecr\.aws|ghcr\.io)\/supabase\/postgrest:v16\.1$/.test(info.Config.Image));
  assert.ok(info.State.Running && !info.HostConfig.Privileged && !info.Mounts?.length);
  const networks=Object.keys(info.NetworkSettings.Networks);
  assert.equal(networks.length,1);
  const network=networks[0];
  assert.ok(!['bridge','host','none'].includes(network));
  const ep=info.NetworkSettings.Networks[network];
  assert.ok(ep.NetworkID && ep.NetworkID===db.NetworkSettings.Networks[network]?.NetworkID);
  assert.ok(/^[0-9a-f]{64}$/.test(info.Id));
  const aliases=(ep.Aliases??[]).filter(v=>v!==info.Id.slice(0,12));
  const cfg=info.Config;
  const env=cfg.Env.filter(v=>!v.startsWith('PGRST_DB_POOL='));
  assert.ok(env.some(v=>v.startsWith('PGRST_DB_URI=')));
  env.push('PGRST_DB_POOL='+pool);
  return {name,network,config:{Image:info.Image,Env:env,Labels:cfg.Labels,Entrypoint:cfg.Entrypoint,Cmd:cfg.Cmd,
    WorkingDir:cfg.WorkingDir,User:cfg.User,ExposedPorts:cfg.ExposedPorts,Healthcheck:cfg.Healthcheck,
    HostConfig:{NetworkMode:network,RestartPolicy:info.HostConfig.RestartPolicy,PortBindings:info.HostConfig.PortBindings,
      ExtraHosts:info.HostConfig.ExtraHosts,LogConfig:info.HostConfig.LogConfig,ReadonlyRootfs:info.HostConfig.ReadonlyRootfs},
    NetworkingConfig:{EndpointsConfig:{[network]:{Aliases:aliases}}}}};
}

// Use the local engine create endpoint to pass the original in-memory environment as JSON.
// Never persist the request or include raw Docker payloads in error messages.
function create(name,config,api) {
  assert.match(api,/^1\.\d+$/);
  return new Promise((resolve,reject)=>{
    const req=request({socketPath:'/var/run/docker.sock',path:'/v'+api+'/containers/create?name='+encodeURIComponent(name),
      method:'POST',headers:{'content-type':'application/json'}},response=>{
      response.resume();
      response.on('end',()=>response.statusCode===201?resolve():reject(Error('REST clone status '+response.statusCode)));
    });
    req.on('error',()=>reject(Error('Isolated REST clone request failed')));
    req.setTimeout(15000,()=>req.destroy());
    req.end(JSON.stringify(config));
  });
}

export async function configureRestPool({docker,inspect,db,pool}){
  assert.equal(process.env.GITHUB_ACTIONS,'true');
  assert.equal(process.env.GITHUB_REPOSITORY,'Yu-HsH/wiki');
  assert.equal(process.env.GITHUB_REF,'refs/heads/investigate/s5-db78-load-20261211');
  assert.equal(process.env.GITHUB_EVENT_NAME,'push');
  // The release browser cells use the exact main frontend (J). Admit that
  // explicit package/pool pair without widening the historical C/F experiment.
  const releaseBrowser=process.env.LOAD_CELL==='J'
    && process.env.S5_RELEASE_PACKAGE_MANIFEST==='server-proposals/s5-memory-latency-release-20261216/manifest.json'
    && process.env.S5_VALIDATION_DB_VARIANT==='memory-latency-release';
  assert.ok(['C','F'].includes(process.env.LOAD_CELL)||releaseBrowser);
  if(releaseBrowser)assert.equal(pool,6);
  assert.equal(process.env.S5_INTEGRATED,'1');
  assert.equal(process.env.LOAD_DB,'78');
  assert.equal(process.env.S5_BUFFER_TRIAL,'224');
  assert.equal(docker('context','show'),'default');
  const info=inspect('supabase_rest_wiki-packet13-r2-clean158');
  const {name,network,config}=prepareRestConfiguration(info,inspect(db),pool);
  const saved=name+'-before-pool';
  const api=docker('version','--format','{{.Server.APIVersion}}');
  docker('stop','-t','10',info.Id);
  docker('rename',info.Id,saved);
  let created=false;
  try {
    await create(name,config,api);
    created=true;
    const current=inspect(name);
    assert.ok(current.Image===info.Image);
    for(const key of ['Entrypoint','Cmd','User','WorkingDir','Labels']) {
      assert.ok(isDeepStrictEqual(current.Config[key],info.Config[key]),'Unexpected change of REST '+key);
    }
    assert.ok(isDeepStrictEqual([...current.Config.Env].sort(),[...config.Env].sort()),'Unexpected REST configuration');
    docker('start',current.Id);
    const started=inspect(name);
    assert.ok(started.State.Running && started.NetworkSettings.Networks[network]?.NetworkID===info.NetworkSettings.Networks[network].NetworkID);
    docker('rm',info.Id);
    return {pool,verified:true,image:info.Config.Image,isolated:true,onlyPoolChanged:true};
  } catch(error) {
    // Both names belong to the just-created disposable stack.
    if(created)try{docker('rm','-f',name);}catch{}
    docker('rename',info.Id,name);
    docker('start',info.Id);
    throw error;
  }
}

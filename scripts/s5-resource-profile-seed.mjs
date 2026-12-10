// Disposable resource-profile fixture only. The caller owns local Docker/DB guards.
// No endpoint, connection, production call, schema change or ANALYZE is performed here.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const quote = value => "'" + String(value).replaceAll("'", "''") + "'";
const fixedAt = '2026-12-01T00:00:00.000Z';
const sourceCount = 5190, activeSources = 3939, targetPool = 55579, linkCount = 918957;
const baseLinks = Math.floor(linkCount / activeSources), extraSources = linkCount % activeSources;
const firstRegion = extraSources * (baseLinks + 1), batchSize = 20000;
const pageBase = 900000000, uuidPrefix = '7d770000-0000-4000-8000-';
const spec = Object.freeze({ version:1, pages:sourceCount, snapshots:sourceCount, activeSources,
  emptySnapshots:sourceCount-activeSources, targetPool, links:linkCount, pageBase, uuidPrefix,
  baseLinksPerSource:baseLinks, extraSources, batchSize, fixedAt,
  revisionId:'1', targetRevisionId:null, requestId:null,
  targetDistribution:'global link ordinal modulo targetPool; uniform synthetic IDs; source pages occupy first5190 target IDs',
  timestampPolicy:'created_at, updated_at and fetched_at are explicitly fixed; no NOW() defaults in seeded rows',
  logicalEncoding:'UTF-8 rows joined with LF and a final LF; fields separated by TAB; null encoded as <null>; UTC timestamps YYYY-MM-DDTHH:mm:ss.SSSZ',
  rowFields:{pages:['page_id','canonical_title','created_at','updated_at'],
    snapshots:['id','page_id','revision_id','canonical_title_snapshot','fetched_at','request_id','created_at'],
    links:['snapshot_id','target_page_id','target_revision_id','target_title_snapshot','link_text','ordinal','created_at']},
  limitations:['Background source pages have one snapshot each; production revision distribution is not reproduced.',
    'Uniform deterministic targets do not reproduce production popularity, title lengths, graph shape or all physical storage layout.',
    'Only source pages are inserted into wiki_pages; target_page_id has no foreign key. Background and foreground IDs are disjoint.'] });
const definitionSha256 = sha256(JSON.stringify(spec));
const pageId = n => String(pageBase + n);
const title = n => 'S5 resource background ' + String(n).padStart(5,'0');
const snapshotId = n => uuidPrefix + (n+1).toString(16).padStart(12,'0');
const sourceFor = n => n < firstRegion ? Math.floor(n/(baseLinks+1)) : extraSources+Math.floor((n-firstRegion)/baseLinks);
const ordinalFor = n => n < firstRegion ? n%(baseLinks+1) : (n-firstRegion)%baseLinks;
const sqlTitle = expression => `('S5 resource background '||lpad((${expression})::text,5,'0'))`;
const sqlSnapshot = expression => `(${quote(uuidPrefix)}||lpad(to_hex((${expression})+1),12,'0'))::uuid`;
const timestampText = column => `to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const tables = "'public.wiki_pages'::regclass,'public.wiki_page_snapshots'::regclass,'public.wiki_snapshot_links'::regclass";
const parse = output => JSON.parse(String(output).trim());

export async function publicCacheEvidence({ sql }) {
  assert.equal(typeof sql,'function');
  const counts = parse(await sql(`SELECT jsonb_build_object('pages',(SELECT count(*) FROM public.wiki_pages),
    'snapshots',(SELECT count(*) FROM public.wiki_page_snapshots),'links',(SELECT count(*) FROM public.wiki_snapshot_links));`));
  const metadata = parse(await sql(`SELECT jsonb_build_object('observedAt',clock_timestamp(),
    'relations',(SELECT jsonb_agg(jsonb_build_object('table',c.relname,'heapBytes',pg_relation_size(c.oid),
      'indexBytes',pg_indexes_size(c.oid),'totalBytes',pg_total_relation_size(c.oid),'estimatedRows',c.reltuples,
      'relpages',c.relpages,'liveEstimate',s.n_live_tup,'deadEstimate',s.n_dead_tup,'lastAnalyze',s.last_analyze,
      'lastAutoanalyze',s.last_autoanalyze) ORDER BY c.relname)
      FROM pg_class c LEFT JOIN pg_stat_user_tables s ON s.relid=c.oid WHERE c.oid IN (${tables})),
    'columnStats',(SELECT coalesce(jsonb_agg(jsonb_build_object('table',tablename,'column',attname,
      'nullFraction',null_frac,'averageWidth',avg_width,'nDistinct',n_distinct,'correlation',correlation)
      ORDER BY tablename,attname),'[]'::jsonb) FROM pg_stats WHERE schemaname='public'
      AND tablename IN('wiki_pages','wiki_page_snapshots','wiki_snapshot_links')),
    'indexes',(SELECT jsonb_agg(jsonb_build_object('table',tablename,'name',indexname,'definition',indexdef)
      ORDER BY tablename,indexname) FROM pg_indexes WHERE schemaname='public'
      AND tablename IN('wiki_pages','wiki_page_snapshots','wiki_snapshot_links')),
    'constraints',(SELECT jsonb_agg(jsonb_build_object('table',conrelid::regclass::text,'name',conname,
      'type',contype,'validated',convalidated,'definition',pg_get_constraintdef(oid)) ORDER BY conrelid,conname)
      FROM pg_constraint WHERE conrelid IN (${tables})));`));
  return { counts, ...metadata, collectionScope:'Exact table counts plus catalog/pg_stats estimates; no ANALYZE or full logical rehash' };
}

function expectedBatch(kind, from, until) {
  const digest = createHash('sha256');
  for(let n=from;n<until;n++) {
    let fields;
    if(kind==='pages')fields=[pageId(n),title(n),fixedAt,fixedAt];
    else if(kind==='snapshots')fields=[snapshotId(n),pageId(n),'1',title(n),fixedAt,'<null>',fixedAt];
    else { const target=n%targetPool; fields=[snapshotId(sourceFor(n)),pageId(target),'<null>',title(target),title(target),String(ordinalFor(n)),fixedAt]; }
    digest.update(fields.join('\t')+'\n');
  }
  return digest.digest('hex');
}

function insertBatch(kind, from, until) {
  const series=`generate_series(${from},${until-1}) AS g(i)`;
  let insert, fields, order;
  if(kind==='pages') {
    insert=`INSERT INTO public.wiki_pages(page_id,canonical_title,created_at,updated_at)
      SELECT (${pageBase}+i)::text,${sqlTitle('i')},${quote(fixedAt)}::timestamptz,${quote(fixedAt)}::timestamptz FROM ${series} ORDER BY i
      RETURNING page_id,canonical_title,created_at,updated_at`;
    fields=['page_id','canonical_title',timestampText('created_at'),timestampText('updated_at')];order='page_id COLLATE "C"';
  } else if(kind==='snapshots') {
    insert=`INSERT INTO public.wiki_page_snapshots(id,page_id,revision_id,canonical_title_snapshot,fetched_at,request_id,created_at)
      SELECT ${sqlSnapshot('i')},(${pageBase}+i)::text,'1',${sqlTitle('i')},${quote(fixedAt)}::timestamptz,NULL,${quote(fixedAt)}::timestamptz
      FROM ${series} ORDER BY i RETURNING id,page_id,revision_id,canonical_title_snapshot,fetched_at,request_id,created_at`;
    fields=['id::text','page_id','revision_id','canonical_title_snapshot',timestampText('fetched_at'),"coalesce(request_id::text,'<null>')",timestampText('created_at')];order='id';
  } else {
    insert=`INSERT INTO public.wiki_snapshot_links(snapshot_id,target_page_id,target_revision_id,target_title_snapshot,link_text,ordinal,created_at)
      SELECT ${sqlSnapshot('source_no')},(${pageBase}+target_no)::text,NULL,${sqlTitle('target_no')},${sqlTitle('target_no')},ordinal_no,${quote(fixedAt)}::timestamptz
      FROM (SELECT i,CASE WHEN i<${firstRegion} THEN i/${baseLinks+1} ELSE ${extraSources}+(i-${firstRegion})/${baseLinks} END AS source_no,
        CASE WHEN i<${firstRegion} THEN i%${baseLinks+1} ELSE (i-${firstRegion})%${baseLinks} END AS ordinal_no,
        i%${targetPool} AS target_no FROM ${series}) generated ORDER BY i
      RETURNING snapshot_id,target_page_id,target_revision_id,target_title_snapshot,link_text,ordinal,created_at`;
    fields=['snapshot_id::text','target_page_id',"coalesce(target_revision_id,'<null>')",'target_title_snapshot',"coalesce(link_text,'<null>')",'ordinal::text',timestampText('created_at')];order='snapshot_id,ordinal';
  }
  return `BEGIN;
    SET LOCAL statement_timeout='8s';
    WITH inserted AS (${insert}) SELECT jsonb_build_object('rows',count(*),'sha256',
      encode(sha256(convert_to(coalesce(string_agg(concat_ws(E'\\t',${fields.join(',')}),E'\\n' ORDER BY ${order})||E'\\n',''),'UTF8')),'hex')) FROM inserted;
    COMMIT;`;
}

export async function seedResourceBackground({ sql, large, onProgress=()=>{} }) {
  assert.equal(typeof sql,'function');assert.equal(typeof large,'boolean');assert.equal(typeof onProgress,'function');
  const began=performance.now();
  const result={version:1,large,spec,definitionSha256,helperFileSha256:sha256(fs.readFileSync(fileURLToPath(import.meta.url))),
    before:await publicCacheEvidence({sql}),batches:[],seededRows:{pages:0,snapshots:0,links:0}};
  assert.deepEqual(result.before.counts,{pages:0,snapshots:0,links:0},'Fresh empty public cache is required before background seeding');
  await onProgress({stage:'background-seed-start',large,definitionSha256,counts:result.before.counts});
  if(large) {
    for(const [kind,total]of [['pages',sourceCount],['snapshots',sourceCount],['links',linkCount]]) {
      for(let from=0;from<total;from+=batchSize) {
        const until=Math.min(from+batchSize,total),expectedSha256=expectedBatch(kind,from,until),start=performance.now();
        const actual=parse(await sql(insertBatch(kind,from,until),{timeoutMs:15000}));
        const batch={kind,from,untilExclusive:until,expectedRows:until-from,actualRows:actual.rows,
          expectedSha256,actualSha256:actual.sha256,elapsedMs:performance.now()-start};
        assert.equal(actual.rows,batch.expectedRows,'Seed RETURNING row count');
        assert.equal(actual.sha256,expectedSha256,'Seed RETURNING logical row hash');
        result.batches.push(batch);result.seededRows[kind]+=actual.rows;
        await onProgress({stage:'background-seed-batch',...batch,seededRows:{...result.seededRows}});
      }
    }
  }
  const manifest=batches=>batches.map(b=>[b.kind,b.from,b.untilExclusive,b.actualRows,b.sha256].join('\t')).join('\n');
  result.expectedLogicalHash=sha256(manifest(result.batches.map(b=>({...b,sha256:b.expectedSha256}))));
  result.logicalHash=sha256(manifest(result.batches.map(b=>({...b,sha256:b.actualSha256}))));
  assert.equal(result.logicalHash,result.expectedLogicalHash);
  result.logicalHashScope='SHA256 of ordered per-batch (kind,from,untilExclusive,rowCount,actual RETURNING hash) manifest; each actual hash independently matched JS expected rows';
  result.after=await publicCacheEvidence({sql});
  assert.deepEqual(result.after.counts,large?{pages:sourceCount,snapshots:sourceCount,links:linkCount}:{pages:0,snapshots:0,links:0});
  if(large) {
    result.shape=parse(await sql(`WITH sources AS (SELECT snapshot_id,count(*) AS links,min(ordinal) AS first_ordinal,max(ordinal) AS last_ordinal
      FROM public.wiki_snapshot_links GROUP BY snapshot_id)
      SELECT jsonb_build_object('activeSources',count(*),'minimumLinks',min(links),'maximumLinks',max(links),
        'extraLinkSources',count(*) FILTER(WHERE links=${baseLinks+1}),'ordinalsContiguous',bool_and(first_ordinal=0 AND last_ordinal=links-1)) FROM sources;`));
    result.shape.distinctTargets=Number(await sql('SELECT count(*) FROM (SELECT target_page_id FROM public.wiki_snapshot_links GROUP BY target_page_id) targets;'));
    result.shape.values=parse(await sql(`SELECT jsonb_build_object('nonNullTargetRevisions',(SELECT count(*) FROM public.wiki_snapshot_links WHERE target_revision_id IS NOT NULL),
      'linkTimestampMismatches',(SELECT count(*) FROM public.wiki_snapshot_links WHERE created_at<>${quote(fixedAt)}::timestamptz),
      'snapshotTimestampMismatches',(SELECT count(*) FROM public.wiki_page_snapshots WHERE created_at<>${quote(fixedAt)}::timestamptz OR fetched_at<>${quote(fixedAt)}::timestamptz),
      'pageTimestampMismatches',(SELECT count(*) FROM public.wiki_pages WHERE created_at<>${quote(fixedAt)}::timestamptz OR updated_at<>${quote(fixedAt)}::timestamptz));`));
    assert.equal(result.shape.activeSources,activeSources);assert.equal(result.shape.minimumLinks,baseLinks);
    assert.equal(result.shape.maximumLinks,baseLinks+1);assert.equal(result.shape.extraLinkSources,extraSources);
    assert.equal(result.shape.ordinalsContiguous,true);assert.equal(result.shape.distinctTargets,targetPool);
    assert.ok(Object.values(result.shape.values).every(value=>value===0));
  }
  result.elapsedMs=performance.now()-began;result.completed=true;
  await onProgress({stage:'background-seed-complete',large,counts:result.after.counts,logicalHash:result.logicalHash,
    definitionSha256,elapsedMs:result.elapsedMs,shape:result.shape??null});
  return result;
}

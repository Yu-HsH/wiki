// Four-way isolated roulette experiment entry point, shared disposable fixture.
import assert from 'node:assert/strict';
import {rouletteSwitch} from './s5-load-roulette-switch.mjs';

export async function measureRoulette(context){
  const {Connection,report,save}=context;
  assert.equal(report.db,78);assert.equal(report.sourceCommit,process.env.GITHUB_SHA);
  assert.equal(context.f.users.length,8);
  const sharedSqlOnly=process.env.S5_SHARED_SQL_ONLY==='1';
  assert.ok(!process.env.S5_SHARED_SQL_ONLY||sharedSqlOnly);
  if(sharedSqlOnly){assert.equal(process.env.S5_SHARED_SQL,'1');assert.equal(process.env.S5_ROULETTE_LIGHT,'parity');}
  const connection=new Connection('roulette-proposal-switch');
  let switcher,primaryError;
  try{
    switcher=await rouletteSwitch({connection,Connection,report,save});
    // Compile, verify privileges and restore every proposal before measuring.
    for(const arm of (process.env.S5_SHARED_SQL==='1'?['single','shared','readonly','shared_sql','readonly_sql']:process.env.S5_ROULETTE_READONLY==='1'?['single','shared','readonly']:process.env.S5_DISPATCH_CORE==='1'?['single','combined','shared']:['original','single','filter','combined']))await switcher.select(arm);
    await switcher.restore();
    if(sharedSqlOnly){
      const {sharedSqlParity}=await import('./s5-load-shared-sql-parity.mjs');
      const {selfTestRouletteComparator}=await import('./s5-load-roulette-compare.mjs');
      report.mode='DB78-shared-sql-oracle-only';report.comparator=selfTestRouletteComparator();
      report.design={players:8,arms:['shared','shared_sql'],scope:'Dedicated E SQL predicate oracle, stable visibility, role and cleanup checks.'};
      report.limitations=['This scoped retry does not rerun roulette/direct-dispatch parity; use the separately retained full-suite artifact with identical proposal SQL.'];
      await sharedSqlParity({...context,switcher,arms:['shared','shared_sql']});
    }else if(process.env.S5_ROULETTE_LIGHT==='memory'){
      const {rouletteMemory}=await import('./s5-load-roulette-memory.mjs');
      await rouletteMemory({...context,switcher});
    }else if(process.env.S5_ROULETTE_LIGHT==='parity'){
      const {rouletteParity}=await import('./s5-load-roulette-parity.mjs');
      await rouletteParity({...context,switcher});
    }else{
      const {rouletteHttp}=await import('./s5-load-roulette-http.mjs');
      await rouletteHttp({...context,switcher});
    }
  }catch(error){
    primaryError=error;
    report.roulettePrimaryError={message:String(error?.message??error),sqlError:connection.sqlError,sqlDiagnostic:connection.stderr?.slice(-4000)};
    save();throw error;
  }finally{
    try{
      if(switcher)await switcher.close();
    }catch(error){
      report.rouletteRestoreError=String(error?.message??error);save();
      if(!primaryError)throw error;
    }finally{await connection.close();}
  }
}

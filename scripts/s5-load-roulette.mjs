// Four-way isolated roulette experiment entry point, shared disposable fixture.
import assert from 'node:assert/strict';
import {rouletteSwitch} from './s5-load-roulette-switch.mjs';

export async function measureRoulette(context){
  const {Connection,report,save}=context;
  assert.equal(report.db,78);assert.equal(report.sourceCommit,process.env.GITHUB_SHA);
  assert.equal(context.f.users.length,8);
  const connection=new Connection('roulette-proposal-switch');
  let switcher;
  try{
    switcher=await rouletteSwitch({connection,report,save});
    if(process.env.S5_ROULETTE_LIGHT==='memory'){
      const {rouletteMemory}=await import('./s5-load-roulette-memory.mjs');
      await rouletteMemory({...context,switcher});
    }else if(process.env.S5_ROULETTE_LIGHT==='parity'){
      const {rouletteParity}=await import('./s5-load-roulette-parity.mjs');
      await rouletteParity({...context,switcher});
    }else{
      const {rouletteHttp}=await import('./s5-load-roulette-http.mjs');
      await rouletteHttp({...context,switcher});
    }
  }finally{
    try{if(switcher)await switcher.close();}finally{await connection.close();}
  }
}

// Valid, isolated S5 envelopes for connection recovery tests. No real room IDs.
const id = n => `99000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const recoveryScope = Object.freeze({
  mode:"group_items", protocol:"s4-product-v1", actorId:id(1), sessionId:id(2),
  participantId:id(3), ownerEpoch:"1",
  binding:Object.freeze({ namespace:"ink-s4-product", schemaVersion:"candidate-v3",
    rulesVersion:"ink-s5-test-v1", catalogVersion:"ink-s5-test-v1",
    modePolicyVersion:"wikipedia-s5-test-v1", policyDigest:"a".repeat(64) }),
});

export function recoveryState({ moves=0, observedAt=Date.now() } = {}) {
  const scope = recoveryScope;
  return { scope, body:{
    ok:true, code:"STATE", testOnly:false, sessionId:scope.sessionId, binding:scope.binding,
    canAct:true, readOnly:false, delivery:"state_only", lifecycleState:"playing",
    serverObservedAt:new Date(observedAt).toISOString(), stateRevision:String(moves+1),
    self:{ participantId:scope.participantId, ownerEpoch:scope.ownerEpoch, status:"playing",
      recipientEventSeq:String(moves), inventoryVersion:"1", progressVersion:String(moves),
      currentPageId:String(moves+1), currentRevisionId:"10", currentSnapshotId:id(moves+10), moveCount:moves },
    inventory:[{ grantId:id(20), slotIndex:0, itemId:"parry", baseTier:"normal", effectiveTier:"normal", modifierKinds:[] },
      { grantId:id(21), slotIndex:1, itemId:"correction", baseTier:"normal", effectiveTier:"normal", modifierKinds:[] }],
    targets:[], warnings:[], effects:[], results:[], itemEffects:[], trapArmed:false,
    protection:null, bookmark:null, supply:{ lastClosedRound:"0", round:"0", outcome:"granted",
      logicalDueAt:new Date(observedAt).toISOString(), grantId:id(20) },
    s5TestOnly:true, s5ModifierPolicy:"grant-v2", modifiers:[], jokerOffers:[],
    rouletteSupplyWeakened:false, phase2Policy:true, search:null, linkIndex:null,
  } };
}

export function recoveryJournal(requestIds=[]) {
  const pending = new Set(requestIds);
  return { list:() => [...pending], add:(_key, id) => pending.add(id), remove:(_key, id) => pending.delete(id) };
}

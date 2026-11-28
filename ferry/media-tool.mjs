// Passive tool declaration. No filesystem or transport port: the current
// turn supplies a one-call-checked recorder, never a file-send destination.
import { Type } from '@sinclair/typebox';

export function registerMediaTool(pi, grant) {
  pi.registerTool({ name:'ferry_attach', label:'Stage Ferry artifacts', exposure:'model-only', executionMode:'sequential',
    description:'For this authorized Ferry turn only: stage finished files from its output directory for the final reply. Not a delivery receipt.',
    prepareLoadout() {
      try { if (grant()?.available() === true) return; } catch { /* Lost wrapper or authority. */ }
      return { hiddenDeclarations:['ferry_attach'] };
    },
    parameters: Type.Object({ paths:Type.Array(Type.String({minLength:1,maxLength:4096}),{minItems:1,maxItems:16}) },{additionalProperties:false}),
    async execute(id, params, signal, _onUpdate, ctx) {
      try {
        const output = grant(); if (!output) throw Error();
        await output.record(id,params.paths,signal,ctx);
        return { content:[{type:'text',text:'Snapshots staged for this Ferry turn. Delivery requires its confirmed final result.'}], details:{} };
      } catch { throw Error('Ferry attachment refused or unavailable for this turn.'); }
    },
  });
}

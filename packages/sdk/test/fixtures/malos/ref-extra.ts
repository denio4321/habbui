const def = {
  id: 'ref',
  name: 'Ref',
  version: '1.0.0',
  setup(ctx: any) { ctx.log(leerId()); },
};
function leerId() { return def.id; }
export default def;
